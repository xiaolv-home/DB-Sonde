/* Tabular CSV / TSV / XLSX parsing, dialect-aware schema inference, and batched
 * transactional INSERT / CREATE TABLE statement generation.
 */
import type { ColumnInfo, DbKind } from "../types";
import { qualifiedTable, quoteIdent, sqlLiteral } from "./sql";
import { parseDelimitedRecords } from "./delimitedText";
import { parseXlsxWorkbook } from "./xlsx";

export const IMPORT_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 200_000;
export const IMPORT_BATCH_SIZE = 200;

export interface ParsedTabularSheet {
  name: string;
  headers: string[];
  rows: string[][];
}

export type LogicalColumnKind = "integer" | "decimal" | "boolean" | "date" | "datetime" | "text";

export interface ImportColumnMapping {
  sourceIndex: number;
  sourceHeader: string;
  enabled: boolean;
  targetName: string;
  sqlType: string;
  logicalKind: LogicalColumnKind;
  nullable: boolean;
}

/** Decode UTF-8 bytes with automatic fallback to GB18030 for Chinese CSV exports from Excel/WPS/ERP. */
export function decodeTextWithGbkFallback(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

export function detectDelimiter(sample: string): string {
  let best = ",";
  let bestScore = 0;
  for (const delimiter of [",", "\t", ";", "|"]) {
    const rows = parseDelimitedRecords(sample, delimiter).filter(row => row.length > 1 || row[0]?.trim()).slice(0, 10);
    const width = rows[0]?.length ?? 0;
    if (width < 2) continue;
    const matching = rows.filter(row => row.length === width).length;
    const score = matching / rows.length * 1000 + width;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

export function parseDelimitedText(text: string, delimiter?: string): string[][] {
  const rows = parseDelimitedRecords(text, delimiter ?? detectDelimiter(text.slice(0, 8192)), true)
    .filter(row => row.length > 1 || row[0] !== "");
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return rows.map(row => row.length === width ? row : [...row, ...Array<string>(width - row.length).fill("")]);
}

export function sanitizeIdentifier(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\s\-./\\()[\]{}:;,'"`]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return fallback;
  return /^\d/.test(cleaned) ? `c_${cleaned}` : cleaned;
}

function normalizeSheet(name: string, matrix: string[][], firstRowIsHeader = true): ParsedTabularSheet {
  if (matrix.length === 0) return { name, headers: [], rows: [] };
  const colCount = matrix[0].length;
  // Preserve source identifiers. Only generated CREATE TABLE columns need
  // sanitized, unique names. A renamed heading could bind to another DB field.
  const headers = firstRowIsHeader
    ? matrix[0]
    : Array.from({ length: colCount }, (_, i) => "col_" + (i + 1));
  const dataRows = firstRowIsHeader ? matrix.slice(1) : matrix;
  if (dataRows.length > IMPORT_MAX_ROWS) {
    throw new Error(`单次导入最多支持 ${IMPORT_MAX_ROWS.toLocaleString()} 行，当前文件有 ${dataRows.length.toLocaleString()} 行`);
  }
  return { name, headers, rows: dataRows };
}

export async function parseImportFile(
  fileName: string,
  buffer: ArrayBuffer | Uint8Array,
  firstRowIsHeader = true,
): Promise<ParsedTabularSheet[]> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength > IMPORT_MAX_FILE_BYTES) {
    throw new Error("导入文件大小超过 50 MB 安全限制");
  }
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const sheets = await parseXlsxWorkbook(bytes);
    const nonEmpty = sheets.filter((s) => s.rows.length > 0);
    if (nonEmpty.length === 0) throw new Error("Excel 文件中没有读取到非空工作表");
    return nonEmpty.map((s) => normalizeSheet(s.name, s.rows, firstRowIsHeader));
  }
  const text = decodeTextWithGbkFallback(bytes);
  const defaultDelimiter = lower.endsWith(".tsv") ? "\t" : undefined;
  const matrix = parseDelimitedText(text, defaultDelimiter);
  if (matrix.length === 0) throw new Error("文件中没有可导入的数据");
  const baseName = fileName.replace(/\.[^.]+$/, "") || "imported_data";
  return [normalizeSheet(baseName, matrix, firstRowIsHeader)];
}

export function sqlTypeForLogical(kind: DbKind | undefined, logical: LogicalColumnKind, maxLen: number): string {
  switch (logical) {
    case "integer":
      if (kind === "sqlite") return "INTEGER";
      if (kind === "oracle") return "NUMBER(19)";
      if (kind === "clickhouse") return "Int64";
      return "BIGINT";
    case "decimal":
      if (kind === "sqlite") return "REAL";
      if (kind === "oracle") return "NUMBER(18, 4)";
      if (kind === "clickhouse") return "Decimal(18, 4)";
      return "DECIMAL(18, 4)";
    case "boolean":
      if (kind === "mysql" || kind === "mariadb") return "TINYINT(1)";
      if (kind === "sqlite") return "INTEGER";
      if (kind === "oracle") return "NUMBER(1)";
      if (kind === "clickhouse") return "Bool";
      return "BOOLEAN";
    case "date":
      return kind === "clickhouse" ? "Date" : "DATE";
    case "datetime":
      if (kind === "postgres") return "TIMESTAMP";
      if (kind === "sqlite") return "TEXT";
      if (kind === "oracle") return "TIMESTAMP";
      if (kind === "clickhouse") return "DateTime";
      return "DATETIME";
    case "text": {
      if (kind === "sqlite") return "TEXT";
      if (kind === "clickhouse") return "String";
      if (maxLen > 1000) return kind === "oracle" ? "CLOB" : "TEXT";
      const sized = Math.min(2000, Math.max(64, Math.ceil((maxLen * 2) / 64) * 64));
      return kind === "oracle" ? `VARCHAR2(${sized})` : `VARCHAR(${sized})`;
    }
  }
}

export function inferColumnMappings(
  sheet: ParsedTabularSheet,
  kind?: DbKind,
  existingColumns?: ColumnInfo[],
): ImportColumnMapping[] {
  const byName = new Map<string, ColumnInfo>();
  const byLower = new Map<string, ColumnInfo | null>();
  for (const col of existingColumns ?? []) {
    byName.set(col.name, col);
    const key = col.name.toLowerCase();
    byLower.set(key, byLower.has(key) ? null : col);
  }

  const exactNames = new Set(sheet.headers);
  const usedNames = new Set<string>();
  return sheet.headers.map((header, idx) => {
    let nonEmpty = 0;
    let hasEmpty = false;
    let maxLen = 0;
    let allInt = true;
    let allDec = true;
    let allBool = true;
    let allDate = true;
    let allDatetime = true;
    let integralDigits = 0;
    let fractionalDigits = 0;

    for (let r = 0; r < sheet.rows.length; r++) {
      const source = sheet.rows[r]?.[idx] ?? "";
      maxLen = Math.max(maxLen, source.length);
      const raw = source.trim();
      if (raw === "") {
        hasEmpty = true;
        continue;
      }
      nonEmpty++;
      // Preserve leading-zero strings like '00123' or >18-digit numbers as text!
      const hasLeadingZero = /^-?0\d+$/.test(raw);
      if (hasLeadingZero || !/^-?\d+$/.test(raw) || raw.replace("-", "").length > 18) {
        allInt = false;
      } else {
        try {
          const big = BigInt(raw);
          if (big < -9223372036854775808n || big > 9223372036854775807n) allInt = false;
        } catch {
          allInt = false;
        }
      }
      if (hasLeadingZero || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw) || raw.replace(/[-.]/g, "").length > 18) {
        allDec = false;
      } else {
        const [whole, fraction = ""] = raw.replace(/^-/, "").split(".");
        integralDigits = Math.max(integralDigits, whole.length);
        fractionalDigits = Math.max(fractionalDigits, fraction.length);
      }
      if (!/^(true|false)$/i.test(raw)) {
        allBool = false;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        allDate = false;
      }
      if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)) {
        allDatetime = false;
      }
    }

    let logical: LogicalColumnKind = "text";
    if (nonEmpty > 0) {
      if (allBool) logical = "boolean";
      else if (allInt) logical = "integer";
      else if (allDec) logical = "decimal";
      else if (allDate) logical = "date";
      else if (allDatetime) logical = "datetime";
    }

    if (existingColumns && existingColumns.length > 0) {
      // Quoted columns can differ only in case. Never guess between two matches.
      const key = header.trim().toLowerCase();
      const guess = byLower.has(key) ? byLower.get(key) : byLower.get(sanitizeIdentifier(header, "").toLowerCase());
      const candidate = byName.get(header) ?? (guess && !exactNames.has(guess.name) ? guess : undefined);
      const matched = candidate && !usedNames.has(candidate.name) ? candidate : undefined;
      if (matched) usedNames.add(matched.name);
      const target = matched ?? existingColumns[0];
      return {
        sourceIndex: idx,
        sourceHeader: header || "#" + (idx + 1),
        enabled: !!matched,
        targetName: matched?.name ?? "",
        sqlType: target.dataType,
        logicalKind: inferLogicalFromDbType(target.dataType, logical),
        nullable: target.nullable,
      };
    }

    const baseTarget = sanitizeIdentifier(header, `col_${idx + 1}`);
    let targetName = baseTarget;
    for (let n = 2; usedNames.has(targetName.toLowerCase()); n++) {
      targetName = `${baseTarget}_${n}`;
    }
    usedNames.add(targetName.toLowerCase());

    const nullable = hasEmpty || nonEmpty === 0;
    const defaultType = sqlTypeForLogical(kind, logical, maxLen);
    const scale = Math.max(4, fractionalDigits);
    const precision = Math.max(18, integralDigits + scale);
    const baseSqlType = logical === "decimal" && kind !== "sqlite"
      ? defaultType.replace("(18, 4)", "(" + precision + ", " + scale + ")")
      : defaultType;
    const sqlType = kind === "clickhouse" && nullable ? `Nullable(${baseSqlType})` : baseSqlType;

    return {
      sourceIndex: idx,
      sourceHeader: header || "#" + (idx + 1),
      enabled: true,
      targetName,
      sqlType,
      logicalKind: logical,
      nullable,
    };
  });
}

export function inferLogicalFromDbType(dbType: string, fallback: LogicalColumnKind = "text"): LogicalColumnKind {
  if (/\b(?:bool|boolean)\b|\btinyint\s*\(\s*1\s*\)/i.test(dbType)) return "boolean";
  if (/\b(int|integer|bigint|smallint|tinyint|mediumint|serial)\b/i.test(dbType)) return "integer";
  if (/\b(decimal|numeric|float|double|real|number|money)\b/i.test(dbType)) return "decimal";
  if (/\b(datetime|timestamp)\b/i.test(dbType)) return "datetime";
  if (/\bdate\b/i.test(dbType)) return "date";
  if (/\b(char|varchar|text|clob|string|json)\b/i.test(dbType)) return "text";
  return fallback;
}

export function buildCreateTableDdl(
  kind: DbKind | undefined,
  database: string | undefined,
  schema: string | undefined,
  table: string,
  mappings: readonly ImportColumnMapping[],
): string {
  const active = mappings.filter((m) => m.enabled && m.targetName.trim());
  if (active.length === 0) throw new Error("请至少勾选一列需要导入的字段");
  const defs = active.map((col) => {
    const quoted = quoteIdent(kind, col.targetName.trim());
    const typeText = col.sqlType.trim() || " VARCHAR(255)";
    if (kind === "clickhouse") {
      return `  ${quoted} ${typeText}`;
    }
    return `  ${quoted} ${typeText}${col.nullable ? "" : " NOT NULL"}`;
  });
  const target = qualifiedTable(kind, database, schema, table.trim());
  const suffix = kind === "clickhouse" ? "\nENGINE = MergeTree()\nORDER BY tuple()" : "";
  return `CREATE TABLE ${target} (\n${defs.join(",\n")}\n)${suffix}`;
}

/** Check a validated decimal literal by moving its decimal point, without rounding or expanding exponents. */
function fitsDecimal(value: string, precision: number, scale: number): boolean {
  const [mantissa, exponent = "0"] = value.replace(/^[+-]/, "").split(/[eE]/);
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  if (first < 0) return true;
  const point = whole.length + Number(exponent);
  const end = digits.replace(/0+$/, "").length;
  return point - first <= precision - scale && end - point <= scale;
}

function importLiteral(raw: string, mapping: ImportColumnMapping, kind: DbKind | undefined, rowNumber: number): string {
  const trimmed = raw.trim();
  const invalid = (reason: string) => new Error("数据第 " + rowNumber + " 行，列「" + mapping.sourceHeader + "」：" + reason);
  if (mapping.logicalKind === "text") {
    return sqlLiteral(raw === "" && mapping.nullable ? null : raw, kind);
  }
  if (trimmed === "") {
    if (!mapping.nullable) throw invalid("目标列不允许空值");
    return "NULL";
  }
  if (mapping.logicalKind === "boolean") {
    const yes = /^(1|true|yes|y)$/i.test(trimmed);
    if (!yes && !/^(0|false|no|n)$/i.test(trimmed)) throw invalid("无法识别布尔值");
    const numeric = kind === "mysql" || kind === "mariadb" || kind === "sqlite" || kind === "oracle";
    return numeric ? (yes ? "1" : "0") : sqlLiteral(yes, kind);
  }
  if (mapping.logicalKind === "integer" || mapping.logicalKind === "decimal") {
    const pattern = mapping.logicalKind === "integer" ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
    if (!pattern.test(trimmed)) throw invalid("不是有效数字");
    const defined = /(?:decimal|numeric|number)\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/i.exec(mapping.sqlType);
    if (defined && !fitsDecimal(trimmed, Number(defined[1]), Number(defined[2] ?? 0))) {
      throw invalid("数字超出目标列的精度或小数位数");
    }
    return trimmed;
  }
  return sqlLiteral(raw, kind);
}

export function buildImportSqlBatch(opts: {
  kind: DbKind | undefined;
  database: string | undefined;
  schema: string | undefined;
  table: string;
  mode: "create" | "append";
  truncateBeforeAppend?: boolean;
  mappings: readonly ImportColumnMapping[];
  rows: readonly string[][];
  batchSize?: number;
}): string[] {
  const { kind, database, schema, table, mode, truncateBeforeAppend, mappings, rows } = opts;
  const active = mappings.filter(m => m.enabled);
  if (active.length === 0) throw new Error("请至少选择一列要导入的字段");
  if (active.some(col => !col.targetName.trim())) throw new Error("已启用的字段需要填写目标列名");
  // Existing identifiers come directly from metadata. Trimming can target a different table.
  const cleanTable = mode === "create" ? table.trim() : table;
  if (!cleanTable.trim()) throw new Error("请输入目标表名");

  const seenTargets = new Set<string>();
  for (const col of active) {
    const key = mode === "create" ? col.targetName.trim().toLowerCase() : col.targetName;
    if (seenTargets.has(key)) throw new Error(`目标列名重复：${col.targetName}`);
    seenTargets.add(key);
  }

  if (mode === "append" && rows.length === 0) throw new Error("没有可追加的记录");
  const statements: string[] = [];
  const target = qualifiedTable(kind, database, schema, cleanTable);
  if (mode === "create") {
    statements.push(buildCreateTableDdl(kind, database, schema, cleanTable, active));
  } else if (truncateBeforeAppend) {
    statements.push("DELETE FROM " + target);
  }

  if (rows.length === 0) return statements;

  const colList = active.map((c) => quoteIdent(kind, mode === "create" ? c.targetName.trim() : c.targetName)).join(", ");
  const batchSize = Math.max(1, opts.batchSize ?? (kind === "oracle" ? 50 : IMPORT_BATCH_SIZE));

  for (let start = 0; start < rows.length; start += batchSize) {
    const chunk = rows.slice(start, start + batchSize);
    if (kind === "oracle") {
      const intoClauses = chunk.map((row, index) => {
        const vals = active
          .map((col) => importLiteral(row[col.sourceIndex] ?? "", col, kind, start + index + 1))
          .join(", ");
        return `  INTO ${target} (${colList}) VALUES (${vals})`;
      });
      statements.push(`INSERT ALL\n${intoClauses.join("\n")}\nSELECT 1 FROM DUAL`);
    } else {
      const tuples = chunk.map((row, index) => {
        const vals = active
          .map((col) => importLiteral(row[col.sourceIndex] ?? "", col, kind, start + index + 1))
          .join(", ");
        return `(${vals})`;
      });
      statements.push(`INSERT INTO ${target} (${colList}) VALUES\n${tuples.join(",\n")}`);
    }
  }
  return statements;
}
