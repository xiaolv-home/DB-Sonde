import type { Cell, QueryResult } from "../types";

export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLS = 16_384;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") return null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function writeU16(out: number[], v: number): void {
  out.push(v & 0xff, (v >>> 8) & 0xff);
}
function writeU32(out: number[], v: number): void {
  out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

async function packZip(entries: { name: string; bytes: Uint8Array }[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: {
    name: Uint8Array;
    crc: number;
    comp: number;
    raw: number;
    method: number;
    offset: number;
  }[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const crc = crc32(entry.bytes);
    const packed = await deflateRaw(entry.bytes);
    const method = packed ? 8 : 0;
    const body = packed ?? entry.bytes;
    const local: number[] = [];
    writeU32(local, 0x04034b50);
    writeU16(local, 20);
    writeU16(local, 0);
    writeU16(local, method);
    writeU16(local, 0);
    writeU16(local, 0);
    writeU32(local, crc);
    writeU32(local, body.length);
    writeU32(local, entry.bytes.length);
    writeU16(local, nameBytes.length);
    writeU16(local, 0);
    const localBuf = new Uint8Array(local);
    chunks.push(localBuf, nameBytes, body);
    central.push({ name: nameBytes, crc, comp: body.length, raw: entry.bytes.length, method, offset });
    offset += localBuf.length + nameBytes.length + body.length;
  }

  const dirStart = offset;
  let dirSize = 0;
  for (const c of central) {
    const head: number[] = [];
    writeU32(head, 0x02014b50);
    writeU16(head, 20);
    writeU16(head, 20);
    writeU16(head, 0);
    writeU16(head, c.method);
    writeU16(head, 0);
    writeU16(head, 0);
    writeU32(head, c.crc);
    writeU32(head, c.comp);
    writeU32(head, c.raw);
    writeU16(head, c.name.length);
    writeU16(head, 0);
    writeU16(head, 0);
    writeU16(head, 0);
    writeU16(head, 0);
    writeU32(head, 0);
    writeU32(head, c.offset);
    const headBuf = new Uint8Array(head);
    chunks.push(headBuf, c.name);
    dirSize += headBuf.length + c.name.length;
  }

  const eocd: number[] = [];
  writeU32(eocd, 0x06054b50);
  writeU16(eocd, 0);
  writeU16(eocd, 0);
  writeU16(eocd, central.length);
  writeU16(eocd, central.length);
  writeU32(eocd, dirSize);
  writeU32(eocd, dirStart);
  writeU16(eocd, 0);
  chunks.push(new Uint8Array(eocd));

  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

// Match control chars prohibited in XML 1.0 using hex escapes (never raw control bytes).
const XML_INVALID_CTRL = new RegExp("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]", "g");

function escapeXml(value: string): string {
  return value
    .replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        default:
          return "&apos;";
      }
    })
    .replace(XML_INVALID_CTRL, "");
}

export function excelColName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

function isDeclaredNumericDbType(typeName: string): boolean {
  return /\b(int|integer|bigint|smallint|tinyint|mediumint|decimal|numeric|number|float|double|real|money|serial)\b/i.test(
    typeName,
  );
}

function classifyXlsxCell(
  value: Cell | Record<string, unknown> | unknown[],
  numericColumn: boolean,
): { kind: "empty" } | { kind: "num"; num: number } | { kind: "bool"; flag: 0 | 1 } | { kind: "str"; text: string } {
  if (value === null || value === undefined || value === "") return { kind: "empty" };
  if (typeof value === "boolean") return { kind: "bool", flag: value ? 1 : 0 };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { kind: "str", text: String(value) };
    // Excel's IEEE-754 numbers only preserve 15 significant digits; >15-digit integers must be text.
    if (Number.isInteger(value) && String(Math.abs(value)).length > 15) {
      return { kind: "str", text: String(value) };
    }
    return { kind: "num", num: value };
  }
  if (typeof value === "object") {
    return { kind: "str", text: JSON.stringify(value) };
  }
  const text = String(value);
  if (numericColumn && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) {
    const sigDigits = text.replace(/^-?0*\.?0*/, "").replace(".", "").length;
    const parsed = Number(text);
    if (sigDigits <= 15 && Number.isFinite(parsed)) {
      return { kind: "num", num: parsed };
    }
  }
  return { kind: "str", text };
}

export function fitsXlsxLimits(rowCount: number, colCount: number): boolean {
  return rowCount + 1 <= XLSX_MAX_ROWS && colCount >= 1 && colCount <= XLSX_MAX_COLS;
}

export async function buildQueryResultXlsxBytes(sheetName: string, result: QueryResult): Promise<Uint8Array> {
  const columns = result.columns;
  const rows = result.rows;
  if (!fitsXlsxLimits(rows.length, Math.max(1, columns.length))) {
    throw new Error(`数据规模（${rows.length.toLocaleString()} 行 × ${columns.length} 列）超出 Excel 单表上限`);
  }

  const enc = new TextEncoder();
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();
  const intern = (v: string): number => {
    const hit = sharedIndex.get(v);
    if (hit !== undefined) return hit;
    const idx = shared.length;
    shared.push(v);
    sharedIndex.set(v, idx);
    return idx;
  };

  const numericCols = columns.map((col) => isDeclaredNumericDbType(col.typeName));

  // Styles:
  // 0 = Normal general
  // 1 = Header (bold + soft fill)
  // 2 = Text '@' (numFmtId=49, preserves leading zeros & >15-digit IDs even after re-editing in Excel)
  const rowXml: string[] = [];
  const headCells = columns
    .map((col, ci) => `<c r="${excelColName(ci)}1" t="s" s="1"><v>${intern(col.name)}</v></c>`)
    .join("");
  rowXml.push(`<row r="1">${headCells}</row>`);

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    let cells = "";
    for (let c = 0; c < columns.length; c++) {
      const classified = classifyXlsxCell(row[c], numericCols[c]);
      if (classified.kind === "empty") continue;
      const ref = `${excelColName(c)}${r + 2}`;
      if (classified.kind === "num") {
        cells += `<c r="${ref}"><v>${classified.num}</v></c>`;
      } else if (classified.kind === "bool") {
        cells += `<c r="${ref}" t="b"><v>${classified.flag}</v></c>`;
      } else {
        cells += `<c r="${ref}" t="s" s="2"><v>${intern(classified.text)}</v></c>`;
      }
    }
    rowXml.push(`<row r="${r + 2}">${cells}</row>`);
  }

  const widths = columns.map((col, ci) => {
    let w = col.name.length * (/[^\x20-\x7e]/.test(col.name) ? 2 : 1.2) + 4;
    const sampleCount = Math.min(rows.length, 200);
    for (let k = 0; k < sampleCount; k++) {
      const cell = rows[k]?.[ci];
      if (cell != null) {
        const s = typeof cell === "object" ? JSON.stringify(cell) : String(cell);
        w = Math.max(w, Math.min(60, s.length * (/[^\x20-\x7e]/.test(s) ? 2 : 1.1) + 3));
      }
    }
    return Math.min(50, Math.max(9, Math.round(w)));
  });

  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const RELS_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const lastCol = excelColName(Math.max(0, columns.length - 1));
  const safeSheet =
    String(sheetName || "Sheet1")
      .replace(/[\\/?*[\]:]/g, " ")
      .trim()
      .slice(0, 31) || "Sheet1";

  const sheetXml =
    HEAD +
    `<worksheet xmlns="${NS}">` +
    `<sheetViews><sheetView workbookViewId="0" tabSelected="1">` +
    `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${rowXml.join("")}</sheetData>` +
    (columns.length > 0 ? `<autoFilter ref="A1:${lastCol}${rows.length + 1}"/>` : "") +
    `</worksheet>`;

  const entries = [
    {
      name: "[Content_Types].xml",
      bytes: enc.encode(
        HEAD +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
          `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
          `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      ),
    },
    {
      name: "_rels/.rels",
      bytes: enc.encode(
        HEAD +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="${RELS_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: "xl/workbook.xml",
      bytes: enc.encode(
        HEAD +
          `<workbook xmlns="${NS}" xmlns:r="${RELS_NS}"><sheets>` +
          `<sheet name="${escapeXml(safeSheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      bytes: enc.encode(
        HEAD +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="${RELS_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
          `<Relationship Id="rId2" Type="${RELS_NS}/sharedStrings" Target="sharedStrings.xml"/>` +
          `<Relationship Id="rId3" Type="${RELS_NS}/styles" Target="styles.xml"/></Relationships>`,
      ),
    },
    {
      name: "xl/styles.xml",
      bytes: enc.encode(
        HEAD +
          `<styleSheet xmlns="${NS}">` +
          `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
          `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
          `<fill><patternFill patternType="solid"><fgColor rgb="FFEFF3F9"/><bgColor indexed="64"/></patternFill></fill></fills>` +
          `<borders count="1"><border/></borders>` +
          `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
          `<cellXfs count="3">` +
          `<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>` +
          `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/>` +
          `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>` +
          `</cellXfs>` +
          `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
          `</styleSheet>`,
      ),
    },
    {
      name: "xl/sharedStrings.xml",
      bytes: enc.encode(
        HEAD +
          `<sst xmlns="${NS}" count="${shared.length}" uniqueCount="${shared.length}">` +
          shared.map((v) => `<si><t xml:space="preserve">${escapeXml(v)}</t></si>`).join("") +
          `</sst>`,
      ),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      bytes: enc.encode(sheetXml),
    },
  ];

  return packZip(entries);
}

/** Chunked base64 encoder (never spreads large arrays into String.fromCharCode). */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    let binary = "";
    for (let j = 0; j < slice.length; j++) binary += String.fromCharCode(slice[j]);
    parts.push(binary);
  }
  return btoa(parts.join(""));
}
