import type { QueryResult } from "../types";
import { defaults, type Preferences } from "./preferenceModel";
import { api } from "./api";
import { inTauri } from "./mockBackend";

export type ExportFormat = "csv" | "json" | "xlsx";

type ExportOptions = Pick<Preferences,
  "csvSeparator" | "csvHeaders" | "csvEndings" | "csvQuote" | "csvBom" | "jsonIndent">;

function csvCell(value: unknown, delimiter: string, quote: boolean): string {
  if (value == null) return quote ? '""' : "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return quote || text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function serializeResult(result: QueryResult, format: ExportFormat, options: ExportOptions = defaults): string {
  if (format === "json") {
    /* 列名会重复:`SELECT * FROM a JOIN b` 两边各有一个 id。直接当对象的键,后一个就把前一个
       覆盖掉了 —— 导出的文件里整列不见,还看不出来。重名的依次加 _2、_3。 */
    const original = new Set(result.columns.map((column) => column.name));
    const used = new Set<string>();
    const keys = result.columns.map((column) => {
      let key = column.name;
      // 改出来的名字也不能撞上别的列本来的名字(真有一列就叫 id_2)
      for (let n = 2; used.has(key) || (key !== column.name && original.has(key)); n += 1) key = `${column.name}_${n}`;
      used.add(key);
      return key;
    });
    const rows = result.rows.map((row) => Object.fromEntries(keys.map((key, index) => [key, row[index]])));
    return JSON.stringify(rows, null, options.jsonIndent);
  }

  const separator = options.csvSeparator === "tab" ? "\t" : options.csvSeparator;
  const newline = options.csvEndings === "LF" ? "\n" : "\r\n";
  const cell = (value: unknown) => csvCell(value, separator, options.csvQuote);
  const header = options.csvHeaders ? result.columns.map(column => cell(column.name)).join(separator) + newline : "";
  return header + result.rows.map(row => row.map(cell).join(separator)).join(newline);
}

export async function exportResultFile(
  result: QueryResult,
  format: ExportFormat,
  baseName = "query-result",
  options: ExportOptions = defaults,
): Promise<string | undefined> {
  if (format === "xlsx") {
    const { buildQueryResultXlsxBytes, bytesToBase64 } = await import("./xlsx");
    const bytes = await buildQueryResultXlsxBytes(baseName, result);
    if (inTauri) {
      return api.saveExport(baseName, "xlsx", bytesToBase64(bytes));
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${baseName}.xlsx`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return undefined;
  }
  const content = serializeResult(result, format, options);
  const payload = format === "csv" && options.csvBom ? `\uFEFF${content}` : content;
  if (inTauri) return api.saveExport(baseName, format, payload);
  const mime = format === "json" ? "application/json" : "text/csv";
  const blob = new Blob([payload], {
    type: `${mime};charset=utf-8`,
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${baseName}.${format}`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  return undefined;
}
