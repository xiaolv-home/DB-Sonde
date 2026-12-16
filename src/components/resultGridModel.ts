import { parseDelimitedRecords, quoteDelimitedField } from "../lib/delimitedText";
/* 结果表格(ResultGrid)里和 React 无关的那部分:单元格怎么显示 / 复制、选区几何、
 * 行的显示顺序(待插入的行穿插在已加载行之间)、求和条取值、粘贴文本拆格子、值的类型转换、撤销记录的形状。
 * 都是纯函数,组件只管状态和事件。 */
import type { FilterOp } from "../lib/queryResultView";
import type { Cell } from "../types";

export const DEFAULT_W = 168;
export const MIN_W = 56;
export const ROW_H = 29;
/** onSave* 回调用这个字样拒绝 = 用户在确认框里点了取消,不算出错。 */
export const CANCELLED = "__update_cancelled__";

// ---- 单元格 ----

export function classify(v: Cell): { cls: string; text: string } {
  if (v === null || v === undefined) return { cls: "null", text: "NULL" };
  if (typeof v === "number") return { cls: "num", text: String(v) };
  if (typeof v === "boolean") return { cls: "bool", text: v ? "true" : "false" };
  if (typeof v === "object") return { cls: "", text: JSON.stringify(v) };
  return { cls: "", text: String(v) };
}

export { isNumericType } from "../lib/columnTypes";

/** Plain-text form of a cell for clipboard copy (NULL → empty, like DBeaver). */
export function cellText(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function cellsEqual(a: Cell, b: Cell): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a === null || a === undefined) && (b === null || b === undefined);
  }
  if (typeof a === "object" || typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** 新加的行里输入的值:空 / NULL → NULL;数值列转成数(超出安全整数范围的大整数留字符串,免得丢精度)。 */
export function parseInsertValue(raw: string, numeric: boolean): Cell {
  const s = raw.trim();
  if (s === "" || s.toUpperCase() === "NULL") return null;
  if (numeric) {
    const n = Number(s);
    if (Number.isFinite(n)) return /^[+-]?\d+$/.test(s) && Number.isSafeInteger(n) ? n : s;
  }
  return raw;
}

/** 筛选框里输入的值:数值列给真正的数(服务端那条路就不加引号,本地比较也按数比)。空串保持空串。 */
export function coerceFilterValue(raw: string, numeric: boolean): Cell {
  const s = raw.trim();
  if (s === "") return "";
  if (s.toUpperCase() === "NULL") return null;
  if (numeric && Number.isFinite(Number(s))) {
    const n = Number(s);
    return s.replace(/[^0-9]/g, "").length > 15 ? s : n;
  }
  return raw;
}

/** 值的短显示:太长就中间省略,避免菜单被撑爆。 */
export function shortFilterVal(value: Cell): string {
  if (value == null) return "NULL";
  const text = cellText(value);
  return text.length > 22 ? `${text.slice(0, 10)} … ${text.slice(-9)}` : text;
}

/** 右键菜单标题里的值:NULL 照写,长了截到 18 个字。 */
export function menuValueLabel(value: Cell): string {
  if (value == null) return "NULL";
  const text = cellText(value);
  return text.length > 18 ? `${text.slice(0, 18)}…` : text;
}

/** The operators offered in the column header's filter form. */
export const FILTER_OPS: { op: FilterOp; label: string }[] = [
  { op: "=", label: "=" },
  { op: "<>", label: "≠" },
  { op: ">", label: ">" },
  { op: ">=", label: "≥" },
  { op: "<", label: "<" },
  { op: "<=", label: "≤" },
  { op: "like", label: "包含" },
];

// ---- 求和条 ----

export { formatAgg, type AggFn, type LineAggregate } from "../lib/decimalAggregate";
import { accumulator, type AggFn, type LineAggregate } from "../lib/decimalAggregate";

// ---- 选区 ----

export interface Pos {
  r: number;
  c: number;
}

/** A rectangular selection area. Several make up a discontinuous selection. */
export interface Rect {
  a: Pos;
  b: Pos;
  full?: boolean;
}

export interface Bounds {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

export const cellKey = (r: number, c: number) => `${r}:${c}`;
export const rectBounds = (r: Rect): Bounds => ({
  r0: Math.min(r.a.r, r.b.r),
  r1: Math.max(r.a.r, r.b.r),
  c0: Math.min(r.a.c, r.b.c),
  c1: Math.max(r.a.c, r.b.c),
});

export function inRanges(ranges: Rect[], r: number, c: number): boolean {
  return ranges.some((rect) => {
    const b = rectBounds(rect);
    return r >= b.r0 && r <= b.r1 && c >= b.c0 && c <= b.c1;
  });
}

/** 所有选区合起来的外接矩形;没选东西是 null。 */
export function selectionBounds(ranges: Rect[]): Bounds | null {
  if (!ranges.length) return null;
  let r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity;
  for (const rect of ranges) {
    const b = rectBounds(rect);
    r0 = Math.min(r0, b.r0); r1 = Math.max(r1, b.r1);
    c0 = Math.min(c0, b.c0); c1 = Math.max(c1, b.c1);
  }
  return { r0, r1, c0, c1 };
}

/** 整列选中(点表头)里有没有第 i 列。 */
export function columnInRanges(ranges: Rect[], i: number): boolean {
  return ranges.some((rect) => {
    if (!rect.full) return false;
    const b = rectBounds(rect);
    return i >= b.c0 && i <= b.c1;
  });
}

/** Yield between chunks so large selections can be cancelled during drag. */
export function* aggregateSteps(
  ranges: Rect[], numericCols: boolean[], valueAt: (r: number, c: number) => Cell, fn: AggFn,
): Generator<void, LineAggregate | null> {
  if (ranges.length !== 1) return null;
  const { r0, r1, c0, c1 } = rectBounds(ranges[0]);
  if (r0 !== r1 && c0 !== c1) return null;
  if (c0 === c1 && !numericCols[c0]) return null;
  const aggregate = accumulator(fn);
  let processed = 0;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (numericCols[c]) aggregate.add(valueAt(r, c));
      if (++processed % 4096 === 0) yield;
    }
  }
  return aggregate.finish();
}

export function lineAggregate(...args: Parameters<typeof aggregateSteps>): LineAggregate | null {
  const iterator = aggregateSteps(...args);
  let part = iterator.next();
  while (!part.done) part = iterator.next();
  return part.value;
}

// ---- 复制 / 粘贴 ----

/** 选区外接矩形里第 r0..r1 行,一行一串制表符分隔;不在选区里的格子(不连续选区的空洞)留空。 */
export function selectionTsvLines(b: Bounds, r1: number, inSel: (r: number, c: number) => boolean, valueAt: (r: number, c: number) => Cell): string[] {
  const lines: string[] = [];
  for (let r = b.r0; r <= r1; r++) {
    const cells: string[] = [];
    for (let c = b.c0; c <= b.c1; c++) cells.push(inSel(r, c) ? cellText(valueAt(r, c)) : "");
    lines.push(cells.length === 1 && cells[0] === "" ? '""' : cells.map(cell => quoteDelimitedField(cell, "\t")).join("\t"));
  }
  return lines;
}

/** External spreadsheets quote text containing tabs and line breaks. */
export function parsePasteMatrix(text: string): string[][] {
  try {
    const rows = parseDelimitedRecords(text, "\t", true);
    return rows.length ? rows : [[""]];
  } catch {
    // Plain clipboard text can begin with a literal quote.
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    return lines.map(line => line.split("\t"));
  }
}

// ---- 行的显示顺序 ----

export interface InsertRow {
  key: string;
  /** 显示在第几条已加载行下面(-1 = 第一行上面);只影响显示,INSERT 本身和顺序无关。 */
  after: number;
  values: (Cell | undefined)[];
}

/** 仅索引待插入行。没有插入时显示行号就是原行号,分页追加无需为全部旧行重新分配对象。 */
export function buildRowIndex(inserts: InsertRow[], rowCount: number) {
  const totalRows = rowCount + inserts.length;
  const sorted = inserts.map(({ after }, index) => ({
    anchor: Math.min(rowCount, Math.max(0, after + 1)), index,
  })).sort((a, b) => a.anchor - b.anchor);
  const positions = sorted.map(({ anchor }, i) => anchor + i);
  const positionOfInsert = new Map(sorted.map(({ index }, i) => [inserts[index].key, positions[i]]));
  const insertByRow = new Map(sorted.map(({ index }, i) => [positions[i], index]));
  const insertAt = (row: number) => insertByRow.get(row) ?? -1;
  const loadedAt = (row: number) => {
    if (row < 0 || row >= totalRows) return -1;
    if (!positions.length) return row;
    let lo = 0, hi = positions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (positions[mid] < row) lo = mid + 1;
      else hi = mid;
    }
    return positions[lo] === row ? -1 : row - lo;
  };
  return { totalRows, loadedAt, insertAt, positionOfInsert };
}

// ---- 撤销 ----

export interface UndoItem {
  key: string;
  had: boolean;
  value: Cell;
}

/** One undoable step. */
export type UndoEntry =
  | { kind: "cells"; items: UndoItem[] }
  | { kind: "col"; column: number; had: boolean; value: Cell; clearedCells: [string, Cell][] }
  | { kind: "addRow"; key: string }
  | { kind: "removeInsert"; row: InsertRow }
  | { kind: "insertCell"; key: string; c: number; prev: Cell | undefined }
  | { kind: "markDelete"; indexes: number[] }
  | { kind: "unmarkDelete"; indexes: number[] };
