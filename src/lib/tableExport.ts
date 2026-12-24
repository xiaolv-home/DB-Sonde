import type { ColumnMeta, DbKind, QueryResult } from "../types";
import { isNumericType } from "./columnTypes";
import { buildCountQuery, buildDataQuery, dateLiteral, likeColumn, quoteIdent, sqlLiteral, type DataQueryOptions } from "./sql";

export const FILTER_OPERATORS = ["=", "<>", ">", ">=", "<", "<=", "LIKE", "IS NULL", "IS NOT NULL"] as const;
export type ExportFilter = { column: ColumnMeta; op: (typeof FILTER_OPERATORS)[number]; value: string };

export function needsFilterValue(op: ExportFilter["op"]): boolean {
  return op !== "IS NULL" && op !== "IS NOT NULL";
}

export function exportWhere(kind: DbKind | undefined, current: string, filters: ExportFilter[]): string {
  const conditions = filters.map(({ column, op, value }) => {
    const left = `${op === "LIKE" ? likeColumn(kind, column.name) : quoteIdent(kind, column.name)} ${op}`;
    if (!needsFilterValue(op)) return left;
    // Keep decimal and integer digits exact, including values beyond JS's safe integer range.
    const raw = value.trim();
    if (op !== "LIKE" && isNumericType(column.typeName)) {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) {
        throw new Error(`字段「${column.name}」需要有效数值（${column.typeName}）`);
      }
      return `${left} ${raw}`;
    }
    if (kind === "oracle" && /^(DATE|TIMESTAMP)\b/i.test(column.typeName) && /^\d{4}-\d{2}-\d{2}$/.test(raw) && op !== "LIKE") {
      return `${left} ${dateLiteral(raw, kind, false)}`;
    }
    return `${left} ${sqlLiteral(value, kind)}`;
  });
  if (current.trim()) conditions.unshift(conditions.length ? `(${current.trim()})` : current.trim());
  return conditions.join(" AND ");
}

export interface TableExportSelection {
  where: string;
  fields?: { name: string; header: string }[];
}

/** 表「数据」页一次最多导出多少行。再多的话内存和文件都扛不住(后端单个导出文件上限 100 MB),
 *  该让人先加筛选条件。 */
export const TABLE_EXPORT_MAX_ROWS = 500_000;

export type TableExportOutcome =
  | { kind: "empty" }
  | { kind: "tooMany"; count: number }
  | { kind: "saved"; count: number; path?: string };

/** 按表「数据」页当前的筛选和排序导出**全部**匹配的行,不只是已经加载的那一页。
 *  先数一遍:超上限就不去取数据,免得白拉几十万行再拒绝。
 *  取的时候多要一行 —— 数完到取之间表可能又进了数据,超了照样拒,不悄悄截断。 */
export async function exportTableData(opts: {
  kind?: DbKind;
  database: string;
  schema: string;
  table: string;
  orderBy?: DataQueryOptions["orderBy"];
  stableBy?: string[];
  selection: TableExportSelection;
  run: (sql: string, maxRows: number) => Promise<QueryResult>;
  save: (result: QueryResult) => Promise<string | undefined>;
  max?: number;
}): Promise<TableExportOutcome> {
  const max = opts.max ?? TABLE_EXPORT_MAX_ROWS;
  const { kind, database, schema, table, selection: { fields, where } } = opts;
  const dataSql = buildDataQuery(kind, database, schema, table, {
    columns: fields?.map((field) => field.name), where,
    orderBy: opts.orderBy, stableBy: opts.stableBy, limit: max + 1, offset: 0,
  });
  const counted = await opts.run(buildCountQuery(kind, database, schema, table, where), 1);
  const rawCount = counted.rows[0]?.[0];
  const count = Number(rawCount);
  if (!/^\d+$/.test(String(rawCount)) || !Number.isFinite(count)) {
    throw new Error("无法确认导出行数，请刷新后重试");
  }
  if (count > max) return { kind: "tooMany", count };
  if (count === 0) return { kind: "empty" };
  const result = await opts.run(dataSql, max + 1);
  if (result.rows.length > max) return { kind: "tooMany", count: result.rows.length };
  if (result.truncated) throw new Error("数据库返回的结果不完整，请缩小筛选范围后重试");
  if (result.rows.length === 0) return { kind: "empty" };
  if (fields && (result.columns.length !== fields.length || fields.some((f, i) => f.name !== result.columns[i].name))) {
    throw new Error("返回的列与导出字段不一致，请刷新表结构后重试");
  }
  const output = fields
    ? { ...result, columns: result.columns.map((col, i) => ({ ...col, name: fields[i].header })) }
    : result;
  return { kind: "saved", count: result.rows.length, path: await opts.save(output) };
}
