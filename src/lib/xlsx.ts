/* Zero-dependency OOXML (.xlsx) writer & reader for query exports and tabular data imports.
 *
 * Key guarantees:
 * 1. Long integer IDs (>15 digits, e.g. Snowflake / order IDs) and leading-zero codes ('001238')
 *    are written as shared strings with Excel's '@' text format (numFmtId=49), preventing Excel
 *    from turning them into 1.8392E+18 scientific notation or stripping leading zeros.
 * 2. Safe numeric values (<=15 significant digits) are written as true numeric cells so Excel
 *    formulas (SUM / AVERAGE / Sort) work out of the box.
 * 3. Reader parses the ZIP Central Directory (handling data-descriptor entries from Excel/WPS/POI),
 *    sharedStrings (including rich-text <r><t> runs while skipping <rPh> furigana), date serial
 *    styles, multi-sheet workbooks, and sparse cell references (A1, C5, AA10).
 */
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

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error("当前环境不支持解压压缩格式的 XLSX 文件");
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
    // Excel treats a literal _xHHHH_ as an escape sequence. Encode just the
    // leading underscore first, then encode controls that XML would discard.
    .replace(/_x(?=[0-9A-Fa-f]{4}_)/g, "_x005F_x")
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
    .replace(XML_INVALID_CTRL, ch => "_x" + ch.charCodeAt(0).toString(16).padStart(4, "0") + "_")
    .replace(/\r/g, "_x000D_");
}

export function excelColName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

export function parseExcelColIndex(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i);
    const upper = code >= 97 ? code - 32 : code;
    if (upper < 65 || upper > 90) break;
    n = n * 26 + (upper - 64);
  }
  return n - 1;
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
    if (sigDigits <= 15 && Number.isFinite(parsed) && (parsed !== 0 || !/[1-9]/.test(text))) {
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

/* ========================= XLSX Reader (for Data Import) ========================= */

export interface ParsedXlsxSheet {
  name: string;
  rows: string[][];
}

function readU16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0;
}

async function unpackZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  if (bytes.length < 22 || readU32LE(bytes, 0) !== 0x04034b50) {
    throw new Error("不是有效的 Excel (.xlsx) 文件");
  }
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (readU32LE(bytes, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("XLSX 压缩包目录结构不完整");

  const entryCount = readU16LE(bytes, eocdOffset + 10);
  const cdOffset = readU32LE(bytes, eocdOffset + 16);
  const dec = new TextDecoder("utf-8");
  const files = new Map<string, Uint8Array>();

  let ptr = cdOffset;
  for (let i = 0; i < entryCount && ptr + 46 <= bytes.length; i++) {
    if (readU32LE(bytes, ptr) !== 0x02014b50) break;
    const method = readU16LE(bytes, ptr + 10);
    const compSize = readU32LE(bytes, ptr + 20);
    const nameLen = readU16LE(bytes, ptr + 28);
    const extraLen = readU16LE(bytes, ptr + 30);
    const commentLen = readU16LE(bytes, ptr + 32);
    const localOffset = readU32LE(bytes, ptr + 42);
    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/^\/+/, "");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > bytes.length || readU32LE(bytes, localOffset) !== 0x04034b50) continue;
    const localNameLen = readU16LE(bytes, localOffset + 26);
    const localExtraLen = readU16LE(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) continue;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      files.set(name, rawSlice);
    } else if (method === 8) {
      files.set(name, await inflateRaw(rawSlice));
    }
  }
  return files;
}

function decodeXmlText(raw: string): string {
  return raw
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&(lt|gt|amp|quot|apos);/g, (_, ent: string) => {
      switch (ent) {
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return "&";
      }
    });
}

/** Rich strings can include phonetic annotations, which are not part of the value. */
function readStringRuns(xml: string): string {
  const body = xml.replace(/<(?:\w+:)?rPh\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?rPh>)/g, "");
  const parts: string[] = [];
  for (const match of body.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) {
    if (match[1]) parts.push(decodeXmlText(match[1]));
  }
  return parts.join("");
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const match of xml.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) {
    out.push(readStringRuns(match[1] ?? ""));
  }
  return out;
}

function parseDateStyleFlags(stylesXml: string): boolean[] {
  const customDateIds = new Set<number>();
  for (const m of stylesXml.matchAll(/<(?:\w+:)?numFmt\b([^>]*)\/?>/g)) {
    const attrs = m[1];
    const idMatch = /\bnumFmtId="(\d+)"/.exec(attrs);
    const codeMatch = /\bformatCode="([^"]*)"/.exec(attrs);
    if (!idMatch || !codeMatch) continue;
    const cleaned = decodeXmlText(codeMatch[1])
      .replace(/\[[^\]]*\]/g, "")
      .replace(/"[^"]*"/g, "")
      .replace(/\\./g, "");
    if (/[ymdhis]/i.test(cleaned) && !/[#0?]/.test(cleaned)) {
      customDateIds.add(Number(idMatch[1]));
    }
  }
  const cellXfsSection = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml)?.[1] ?? "";
  const flags: boolean[] = [];
  for (const xfMatch of cellXfsSection.matchAll(/<(?:\w+:)?xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)) {
    const id = Number(/\bnumFmtId="(\d+)"/.exec(xfMatch[1])?.[1] ?? "0");
    const builtinDate = (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47);
    flags.push(builtinDate || customDateIds.has(id));
  }
  return flags;
}

function formatExcelSerialDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return String(serial);
  // Excel's 1900 epoch treats 1900-02-29 (serial 60) as existing.
  const wholeDays = Math.floor(serial);
  const adjustedDays = wholeDays >= 60 ? wholeDays - 1 : wholeDays;
  const fracSeconds = Math.round((serial - wholeDays) * 86400);
  const baseUtc = Date.UTC(1899, 11, 31) + adjustedDays * 86_400_000 + fracSeconds * 1000;
  const dt = new Date(baseUtc);
  const p2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  const datePart = `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`;
  if (fracSeconds === 0) return datePart;
  return `${datePart} ${p2(dt.getUTCHours())}:${p2(dt.getUTCMinutes())}:${p2(dt.getUTCSeconds())}`;
}

function parseWorksheetRows(xml: string, sharedStrings: string[], dateStyles: boolean[], dateOffset: number): string[][] {
  const rawRows: string[][] = [];
  let maxCols = 0;
  for (const rowMatch of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    if (!rowMatch[1]) continue;
    const cells: string[] = [];
    let nextCol = 0;
    for (const cMatch of rowMatch[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cMatch[1];
      const inner = cMatch[2] ?? "";
      const refMatch = /\br="([A-Za-z]+)\d+"/.exec(attrs);
      const colIdx = refMatch ? parseExcelColIndex(refMatch[1]) : nextCol;
      if (colIdx < 0 || colIdx >= XLSX_MAX_COLS) throw new Error("工作表包含超出 Excel 范围的列");
      nextCol = colIdx + 1;
      const cellType = /\bt="([^"]*)"/.exec(attrs)?.[1] ?? "";
      const styleIdx = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? "-1");
      let value = "";
      if (cellType === "inlineStr") {
        value = readStringRuns(inner);
      } else {
        const rawVal = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1] ?? "";
        if (rawVal === "") {
          value = "";
        } else if (cellType === "s") {
          if (!/^\d+$/.test(rawVal) || Number(rawVal) >= sharedStrings.length) {
            throw new Error("Excel 文本索引无效，请重新保存工作簿后重试");
          }
          value = sharedStrings[Number(rawVal)];
        } else if (cellType === "b") {
          value = rawVal === "1" || rawVal.toLowerCase() === "true" ? "true" : "false";
        } else if (cellType === "str" || cellType === "e") {
          value = decodeXmlText(rawVal);
        } else {
          const num = Number(rawVal);
          if (styleIdx >= 0 && dateStyles[styleIdx] && Number.isFinite(num)) {
            value = formatExcelSerialDate(num + dateOffset);
          } else {
            value = decodeXmlText(rawVal);
          }
        }
      }
      while (cells.length <= colIdx) cells.push("");
      cells[colIdx] = value;
    }
    if (cells.some((c) => c.trim() !== "")) {
      maxCols = Math.max(maxCols, cells.length);
      rawRows.push(cells);
    }
  }
  return rawRows.map((r) => {
    if (r.length >= maxCols) return r;
    const padded = [...r];
    while (padded.length < maxCols) padded.push("");
    return padded;
  });
}

export async function parseXlsxWorkbook(input: ArrayBuffer | Uint8Array): Promise<ParsedXlsxSheet[]> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const files = await unpackZipEntries(bytes);
  const dec = new TextDecoder("utf-8");
  const getXml = (path: string) => {
    const hit = files.get(path);
    return hit ? dec.decode(hit) : "";
  };

  const sharedStrings = files.has("xl/sharedStrings.xml")
    ? parseSharedStrings(getXml("xl/sharedStrings.xml"))
    : [];
  const dateStyles = files.has("xl/styles.xml") ? parseDateStyleFlags(getXml("xl/styles.xml")) : [];

  const relsXml = getXml("xl/_rels/workbook.xml.rels");
  const relTargets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<(?:\w+:)?Relationship\b([^>]*)\/?>/g)) {
    const id = /\bId="([^"]*)"/.exec(m[1])?.[1];
    const target = /\bTarget="([^"]*)"/.exec(m[1])?.[1];
    if (id && target) {
      const normalized = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
      relTargets.set(id, normalized);
    }
  }

  const wbXml = getXml("xl/workbook.xml");
  // Both Excel date systems occur in workbooks created on macOS.
  const dateOffset = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904=["'](?:1|true)["']/i.test(wbXml) ? 1462 : 0;
  const sheets: ParsedXlsxSheet[] = [];
  for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b([^>]*)\/?>/g)) {
    const name = decodeXmlText(/\bname="([^"]*)"/.exec(m[1])?.[1] ?? "Sheet");
    const rId = /\br:id="([^"]*)"/.exec(m[1])?.[1] ?? "";
    const targetPath = relTargets.get(rId) ?? `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const sheetXml = getXml(targetPath);
    if (!sheetXml) continue;
    sheets.push({ name, rows: parseWorksheetRows(sheetXml, sharedStrings, dateStyles, dateOffset) });
  }

  if (sheets.length === 0 && files.has("xl/worksheets/sheet1.xml")) {
    sheets.push({
      name: "Sheet1",
      rows: parseWorksheetRows(getXml("xl/worksheets/sheet1.xml"), sharedStrings, dateStyles, dateOffset),
    });
  }
  return sheets;
}
