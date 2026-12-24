import type { Cell, QueryResult } from "../types";
import { isNumericType } from "./columnTypes";
import { compareText } from "./collate";

export type FilterOp = "=" | "<>" | ">" | ">=" | "<" | "<=" | "like";
export interface FilterCond { column: string; columnIndex?: number; op: FilterOp; value: Cell; }
export interface GridSort { column: string; columnIndex?: number; dir: "asc" | "desc"; }
export interface ResultView { sort: GridSort | null; filters: FilterCond[]; }
export const EMPTY_RESULT_VIEW: ResultView = { sort: null, filters: [] };
const isNull = (value: Cell) => value === null || value === undefined;

/** Plain-text form of a cell for clipboard copy (NULL → empty, like DBeaver). */
export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Compare numeric database strings without rounding BIGINT/DECIMAL through Number. */
function decimal(value: Cell) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const match = /^([+-]?)(\d*\.?\d+)(?:e([+-]?\d+))?$/i.exec(String(value).trim());
  if (!match) return null;
  const exponent = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(exponent)) return null;
  const fraction = match[2].includes(".") ? match[2].length - match[2].indexOf(".") - 1 : 0;
  const digits = match[2].replace(".", "").replace(/^0+/, "") || "0";
  return { sign: digits === "0" ? 0 : match[1] === "-" ? -1 : 1, digits, order: digits.length + exponent - fraction };
}
// 无前导零的整数、同精度定点数可以直接比较位数与字符,不创建中间数字串。
const plainDecimal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
export function compareCells(a: Cell, b: Cell): number {
  if (isNull(a) || isNull(b)) return isNull(a) ? isNull(b) ? 0 : 1 : -1;
  if (a === b) return 0;
  if (typeof a === "number" && typeof b === "number" && Number.isFinite(a) && Number.isFinite(b)) {
    return a < b ? -1 : 1;
  }
  if (typeof a === "string" && typeof b === "string" && (a[0] === "-") === (b[0] === "-")
      && plainDecimal.test(a) && plainDecimal.test(b)) {
    const dotA = a.indexOf("."), dotB = b.indexOf(".");
    const scaleA = dotA < 0 ? 0 : a.length - dotA - 1;
    const scaleB = dotB < 0 ? 0 : b.length - dotB - 1;
    if (scaleA === scaleB) {
      const order = a.length === b.length ? (a < b ? -1 : 1) : Math.sign(a.length - b.length);
      return a[0] === "-" ? -order : order;
    }
  }
  const left = decimal(a), right = decimal(b);
  if (left && right) {
    if (left.sign !== right.sign) return left.sign - right.sign;
    if (left.sign === 0) return 0;
    if (left.order !== right.order) return Math.sign(left.order - right.order) * left.sign;
    const width = Math.max(left.digits.length, right.digits.length);
    const l = left.digits.padEnd(width, "0"), r = right.digits.padEnd(width, "0");
    return (l === r ? 0 : l < r ? -1 : 1) * left.sign;
  }
  if (left || right) return left ? -1 : 1;
  // 文本比较走 lib/collate 的那一份 —— 原来是系统默认语言、没有 numeric,
  // 跟看板表格/图表的顺序对不上(同一列网点名两个地方两种排法)。
  return compareText(cellText(a), cellText(b));
}
export function eqCells(a: Cell, b: Cell): boolean {
  if (isNull(a) || isNull(b)) return isNull(a) && isNull(b);
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  if (typeof a === "number" || typeof b === "number") {
    if (typeof a === "number" && !Number.isFinite(a)) return false;
    if (typeof b === "number" && !Number.isFinite(b)) return false;
    return compareCells(a, b) === 0;
  }
  return typeof a === "object" || typeof b === "object" ? JSON.stringify(a) === JSON.stringify(b) : String(a) === String(b);
}
export function matchFilter(cell: Cell, op: FilterOp, value: Cell, numeric = false): boolean {
  if (op === "=" || op === "<>") {
    if (isNull(value)) return op === "=" ? isNull(cell) : !isNull(cell);
    if (isNull(cell)) return false;
    const equal = numeric && typeof cell === "string" && typeof value === "string"
      ? compareCells(cell, value) === 0 : eqCells(cell, value);
    return op === "=" ? equal : !equal;
  }
  if (isNull(cell) || isNull(value)) return false;
  if (op === "like") return cellText(cell).toLowerCase().includes(cellText(value).toLowerCase());
  const order = compareCells(cell, value);
  return op === ">" ? order > 0 : op === ">=" ? order >= 0 : op === "<" ? order < 0 : order <= 0;
}
/** Drop only references to missing columns; refreshing data retains valid view settings. */
export function reconcileResultView(view: ResultView, result: QueryResult): ResultView {
  const exists = (ref: GridSort | FilterCond) => resolveColumn(result, ref) >= 0;
  const sort = view.sort && exists(view.sort) ? view.sort : null;
  const filters = view.filters.filter(exists);
  return sort === view.sort && filters.length === view.filters.length ? view : { sort, filters };
}
/** Retain recent filter/sort settings only, independent of the query results. */
export function rememberView<T>(previous: Record<string, T>, key: string, value: T, limit = 24) {
  if (limit < 1) return {} as Record<string, T>;
  const entries = Object.entries(previous).filter(([id]) => id !== key);
  return { ...Object.fromEntries(entries.slice(Math.max(0, entries.length - limit + 1))), [key]: value } as Record<string, T>;
}

export function resultViewKey(sql: string, execution: number, resultSet = 0): string {
  return JSON.stringify([sql, execution, resultSet]);
}
function resolveColumn(result: QueryResult, ref: GridSort | FilterCond): number {
  if (ref.columnIndex != null) return result.columns[ref.columnIndex]?.name === ref.column ? ref.columnIndex : -1;
  return result.columns.findIndex(column => column.name === ref.column);
}

/** Presentation only: immutable rows, no query execution or platform dependency. */
export function applySortFilter(result: QueryResult, sort: GridSort | null, filters: FilterCond[]): QueryResult {
  if (!sort && !filters.length) return result;
  const conditions = filters.map(filter => ({ index: resolveColumn(result, filter), filter }))
    .filter(condition => condition.index >= 0)
    .map(condition => ({ ...condition, numeric: isNumericType(result.columns[condition.index].typeName) }));
  const sortIndex = sort ? resolveColumn(result, sort) : -1;
  if (!conditions.length && sortIndex < 0) return result;

  // 筛选只走一遍。筛选或切片都会产生独立数组,排序时可直接复用。
  const rows = conditions.length ? result.rows.filter(row => {
    for (const { index, filter, numeric } of conditions) {
      if (!matchFilter(row[index], filter.op, filter.value, numeric)) return false;
    }
    return true;
  }) : result.rows.slice();
  if (sort && sortIndex >= 0) {
    const direction = sort.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const left = a[sortIndex], right = b[sortIndex];
      const order = compareCells(left, right);
      return isNull(left) || isNull(right) ? order : order * direction;
    });
  }
  return { ...result, rows };
}
