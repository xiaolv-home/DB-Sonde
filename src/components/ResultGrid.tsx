import { usePreferenceFields } from "../hooks/usePreferenceFields";
import { updatePreferences, usePreferences } from "../store/preferences";
import { useGridDrafts } from "./useGridDrafts";
import type { FilterOp, FilterCond, GridSort } from "../lib/queryResultView";
import { useFloatingCorner, usePointerDrag } from "../hooks/useDrag";
import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { useHoverHint } from "../hooks/useHoverHint";
import { useGridViewport, type CaptureViewport, type GridViewport } from "./useGridViewport";
import { columnOffsets } from "./gridWindow";
import { selectionEdges } from "./gridSelectionEdges";
import { useGridWindow } from "./useGridWindow";
import { ChevronDown, ChevronUp } from "lucide-react";
import { parseEditedValue } from "../lib/tableEditing";
import { useGridSummary, copyGrid, copiedMask } from "./gridTransfer";
import { readClipboardText } from "../lib/clipboard";
import type { GridChanges } from "../lib/tableWrite";
import { rowAt, type GridData } from "../lib/rowPages";
import type { Cell, EditDraft } from "../types";
import { useAi } from "../features/ai/aiStore";
import { useI18n } from "../hooks/useI18n";
import { GridFilterBar, ResultGridOverlays } from "./ResultGridOverlays";
import {
  buildRowIndex, CANCELLED, cellKey, cellsEqual, cellText, classify, columnInRanges,
  DEFAULT_W, inRanges, isNumericType, MIN_W,
  parseInsertValue, parsePasteMatrix, rectBounds, selectionBounds, selectionTsvLines,
  type Pos, type Rect, type UndoItem,
} from "./resultGridModel";

export type { FilterOp, FilterCond, GridSort } from "../lib/queryResultView";
export type { AggFn } from "./resultGridModel";

const AGG_DEFAULT_POS = { right: 16, bottom: 14 };

interface Props {
  result: GridData;
  initialViewport?: GridViewport;
  captureViewport?: React.Ref<CaptureViewport>;
  editable?: boolean;
  /** Persist all staged cell edits. */
  onSaveEdits?: (edits: EditDraft[]) => Promise<void>;
  onSaveTable?: (changes: GridChanges) => Promise<void>;
  onEditError?: (message: string) => void;
  /** 按列名给出能否为 NULL(来自表元数据)。决定清空单元格存 NULL 还是 ''。 */
  nullableColumns?: Record<string, boolean>;
  /** 列注释(表定义里的 COMMENT)。有的话,鼠标停在表头上第一行就显示它。 */
  columnComments?: Record<string, string>;
  onDirtyChange?: (dirty: boolean) => void;
  /** Current sort keys. An array preserves SQL precedence; a singleton remains
   *  accepted for query-result grids that sort locally. */
  sort?: GridSort | GridSort[] | null;
  /** 请求完成前表头仍对应可见数据，菜单可以继续修改正在请求的组合排序。 */
  menuSort?: GridSort[];
  /** Sort a column (from the header right-click menu). */
  onSortColumn?: (columnName: string, dir: "asc" | "desc", columnIndex: number) => void;
  /** Add or update one key without discarding the existing sort chain. */
  onAddSortColumn?: (columnName: string, dir: "asc" | "desc") => void;
  /** Remove only one key from a multi-column sort chain. */
  onRemoveSortColumn?: (columnName: string) => void;
  /** Clear the current sort ("no sort"). */
  onClearSort?: () => void;
  /** Add a filter condition (AND-combined with any existing ones). */
  onFilterByValue?: (columnName: string, value: Cell, op: FilterOp, columnIndex: number) => void;
  onClearFilter?: () => void;
  hasFilter?: boolean;
  /** Active filter conditions, shown as removable chips above the grid. */
  filters?: FilterCond[];
  onRemoveFilter?: (index: number) => void;
  /** Called when scrolled near the bottom, to fetch the next page. */
  onLoadMore?: () => void;
  loadingMore?: boolean;
}

export default function ResultGrid({
  result,
  initialViewport,
  captureViewport,
  editable = false,
  onSaveEdits,
  onSaveTable,
  onEditError,
  nullableColumns,
  columnComments,
  onDirtyChange,
  sort,
  menuSort,
  onSortColumn,
  onAddSortColumn,
  onRemoveSortColumn,
  onClearSort,
  onFilterByValue,
  onClearFilter,
  hasFilter,
  filters,
  onRemoveFilter,
  onLoadMore,
  loadingMore,
}: Props) {
  const { t } = useI18n();
  const parentRef = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useState<Record<number, number>>(() => initialViewport?.widths ?? {});
  const [selection, setRanges] = useState<Rect[]>([]);
  const [active, setActive] = useState<Pos | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number; value: string; changed?: boolean } | null>(null);
  const {
    edits, setEdits, colOps, setColOps, inserts, setInserts, deletes, setDeletes,
    dirtyCount, undoRef, undo, revertAll,
  } = useGridDrafts();
  const [cellMenu, setCellMenu] = useState<{ x: number; y: number; colName: string; c: number; value: Cell } | null>(null);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number; c: number } | null>(null);
  // 表头菜单打开时读一次剪贴板,用来渲染「剪贴板」那组筛选项(对齐 DBeaver)。
  const [customFilter, setCustomFilter] = useState<{ column: string; c: number; op: FilterOp } | null>(null);
  const [hClip, setHClip] = useState("");
  const [gutterMenu, setGutterMenu] = useState<{ x: number; y: number; vi: number } | null>(null);
  const sorts = !sort ? [] : Array.isArray(sort) ? sort : [sort];
  const insertSeq = useRef(0);
  const scrollToKeyRef = useRef<string | null>(null);
  const dragColumn = usePointerDrag();
  const savingRef = useRef(false);
  const pasteGeneration = useRef(0);
  const dragRef = useRef<null | "cell" | "col">(null);
  const anchorRef = useRef<Pos | null>(null);
  const anchorColRef = useRef<number | null>(null);
  const commitGuardRef = useRef(false);
  const suppressLoadRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const { aggregate: aggFn, nullText, rowHeight, stripes, numericRight, showTypes, columnLines, hintDelay } =
    usePreferenceFields("aggregate", "nullText", "rowHeight", "stripes", "numericRight", "showTypes", "columnLines", "hintDelay");

  // 求和条可以拖开,免得挡住数据
  const aggFloat = useFloatingCorner("sonde.aggInfoPos", AGG_DEFAULT_POS);
  /** 加行 / 删行得存得下去才给:表格可编辑,而且调用方接了保存行改动的通道。
   *  只读结果、或者只能改单元格的查询结果上点了「删除行」,行会被划掉却既存不了也撤不回。 */
  const canChangeRows = editable && !!onSaveTable;
  useEffect(() => {
    onDirtyChange?.(dirtyCount > 0 || editing !== null);
  }, [dirtyCount, editing, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const cols = result.columns;
  const rows = result.rows;

  useLayoutEffect(() => {
    pasteGeneration.current += 1;
    return () => { pasteGeneration.current += 1; };
  }, [active, selection, rows, edits, inserts, colOps, editable]);


  // A selection drag can end outside the window or be cancelled by the OS.
  useEffect(() => {
    const up = () => {
      dragRef.current = null;
    };
    window.addEventListener("mouseup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("mouseup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", up);
    };
  }, []);

  const { loadedAt, insertAt, totalRows, positionOfInsert } = useMemo(
    () => buildRowIndex(inserts, rows.length), [inserts, rows.length],
  );

  // Insertions and removals change the row addressed by a visual index.
  // Never leave a selection pointing at the row that moved into its place.
  const insertCount = useRef(inserts.length);
  useLayoutEffect(() => {
    if (insertCount.current === inserts.length) return;
    insertCount.current = inserts.length;
    anchorRef.current = null;
    dragRef.current = null;
    setActive(null);
    setRanges([]);
  }, [inserts.length]);

  const rememberScroll = useGridViewport(parentRef, cols, widths, rowHeight, captureViewport, initialViewport);

  const gutterW = useMemo(() => {
    const digits = String(totalRows).length;
    return Math.max(46, 22 + digits * 8);
  }, [totalRows]);

  const widthOf = useCallback((c: number) => widths[c] ?? DEFAULT_W, [widths]);
  const offsets = useMemo(() => columnOffsets(cols.length, widthOf), [cols.length, widthOf]);
  const contentWidth = gutterW + offsets[cols.length];
  const { rows: visibleRows, columns: visibleColumns } = useGridWindow(parentRef, totalRows, offsets, editing, rowHeight);

  const firstVisibleRow = () => Math.max(0, Math.floor((parentRef.current?.scrollTop ?? 0) / rowHeight));
  const reveal = useCallback((row: number, column: number) => {
    const el = parentRef.current;
    if (!el) return;
    const headerHeight = el.querySelector<HTMLElement>(".grid-head")?.offsetHeight ?? 0;
    const top = row * rowHeight;
    const bottom = top + rowHeight + headerHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    const left = offsets[column];
    const right = gutterW + offsets[column + 1];
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  }, [gutterW, offsets, rowHeight]);

  useEffect(() => {
    const key = scrollToKeyRef.current;
    if (!key) return;
    const pos = positionOfInsert.get(key);
    if (pos == null) return;
    scrollToKeyRef.current = null;
    anchorRef.current = { r: pos, c: 0 };
    setActive({ r: pos, c: 0 });
    setRanges([{ a: { r: pos, c: 0 }, b: { r: pos, c: 0 } }]);
    suppressLoadRef.current = true;
    reveal(pos, 0);
    parentRef.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => { suppressLoadRef.current = false; }, 300);
    return () => { window.clearTimeout(timer); suppressLoadRef.current = false; };
  }, [positionOfInsert, reveal]);

  // Alignment follows the column's declared type, not each value's runtime type
  // (so a DECIMAL returned as a string still right-aligns).
  const numericCols = useMemo(() => cols.map((c) => isNumericType(c.typeName)), [cols]);
  const nullableCols = useMemo(() => cols.map((c) => nullableColumns?.[c.name]), [cols, nullableColumns]);

  const valueAt = useCallback(
    (pos: number, c: number): Cell => {
      const r = loadedAt(pos);
      if (r < 0) return inserts[insertAt(pos)]?.values[c] ?? null;
      if (colOps.size && colOps.has(c)) return colOps.get(c) as Cell;
      if (edits.size) {
        const key = cellKey(r, c);
        if (edits.has(key)) return edits.get(key) as Cell;
      }
      return rowAt(rows, r)?.[c] ?? null;
    },
    [loadedAt, insertAt, colOps, edits, rows, inserts],
  );
  const isInsertRow = useCallback((pos: number) => insertAt(pos) >= 0, [insertAt]);

  // ---- selection geometry ----
  // 只有点列头的整列选择随分页扩展,普通拖选保持原来的起止行。
  const ranges = useMemo(() => selection.map(rect => rect.full
    ? { ...rect, b: { ...rect.b, r: Math.max(0, totalRows - 1) } }
    : rect), [selection, totalRows]);
  const outline = useMemo(() => selectionEdges(ranges, offsets, gutterW, totalRows, rowHeight),
    [ranges, offsets, gutterW, totalRows, rowHeight]);
  const inSel = useCallback((r: number, c: number) => inRanges(ranges, r, c), [ranges]);
  const bounds = useMemo(() => selectionBounds(ranges), [ranges]);
  const multiCells =
    !!bounds && (bounds.r0 !== bounds.r1 || bounds.c0 !== bounds.c1 || ranges.length > 1);
  const columnUpdateActive = useMemo(() => {
    if (!onSaveTable || ranges.length !== 1 || !ranges[0].full) return false;
    const b = rectBounds(ranges[0]);
    return b.c0 === b.c1;
  }, [ranges, onSaveTable]);
  const colSelected = useCallback((i: number) => columnInRanges(ranges, i), [ranges]);

  const summary = useGridSummary(ranges, numericCols, valueAt, aggFn);

  const startResize = (c: number, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widthOf(c);
    dragColumn(e, {
      cursor: "col-resize",
      move: ({ clientX }) => {
        const width = Math.max(MIN_W, startW + clientX - startX);
        setWidths(previous => previous[c] === width ? previous : { ...previous, [c]: width });
      },
    });
  };

  // ---- cell selection gestures (single, range via shift, discontinuous via ⌘) ----
  const onCellMouseDown = (r: number, c: number, e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".cell-editor")) return;
    pasteGeneration.current++;
    parentRef.current?.focus({ preventScroll: true });
    if (e.shiftKey && anchorRef.current) {
      setRanges([{ a: anchorRef.current, b: { r, c } }]);
      setActive({ r, c });
      dragRef.current = "cell";
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      setRanges((prev) => [...prev, { a: { r, c }, b: { r, c } }]);
    } else {
      setRanges([{ a: { r, c }, b: { r, c } }]);
    }
    anchorRef.current = { r, c };
    setActive({ r, c });
    dragRef.current = "cell";
  };
  const onCellMouseEnter = (r: number, c: number) => {
    // 正在改某一格(光标在闪)时,鼠标划过别的格子不改选区:在输入框里拖着选文字难免划出去,
    // 划到的邻格若进了选区,回车会把值一起填进去,等于改坏了旁边的格子
    if (dragRef.current !== "cell" || editing) return;
    setRanges((prev) =>
      prev.length ? [...prev.slice(0, -1), { a: prev[prev.length - 1].a, b: { r, c } }] : prev,
    );
  };

  // Select whole rows by clicking the row-number gutter: plain click = this row,
  // ⇧ = every row from the anchor to here, ⌘ = add this row (⌘ again on it takes it out),
  // the same as the column header and as cells.
  const rowRect = (r: number): Rect => ({ a: { r, c: 0 }, b: { r, c: Math.max(0, cols.length - 1) } });
  const selectRow = (r: number, e?: React.MouseEvent) => {
    const last = Math.max(0, cols.length - 1);
    if (e?.shiftKey && anchorRef.current) {
      setRanges([{ a: { r: anchorRef.current.r, c: 0 }, b: { r, c: last } }]);
    } else if (e && (e.metaKey || e.ctrlKey)) {
      setRanges((prev) => {
        const same = (x: Rect) => Math.min(x.a.r, x.b.r) === r && Math.max(x.a.r, x.b.r) === r
          && Math.min(x.a.c, x.b.c) === 0 && Math.max(x.a.c, x.b.c) === last;
        return prev.some(same) && prev.length > 1 ? prev.filter((x) => !same(x)) : [...prev, rowRect(r)];
      });
      anchorRef.current = { r, c: 0 };
    } else {
      setRanges([rowRect(r)]);
      anchorRef.current = { r, c: 0 };
    }
    setActive({ r, c: 0 });
    parentRef.current?.focus();
  };

  // ---- column selection via the header (click = select, no sort) ----
  const columnRect = (c: number, end = c): Rect => ({ a: { r: 0, c }, b: { r: 0, c: end }, full: true });
  const onHeaderMouseDown = (i: number, e: React.MouseEvent) => {
    if (e.button === 2) return;
    if (e.shiftKey && anchorColRef.current != null) {
      setRanges([columnRect(anchorColRef.current, i)]);
    } else if (e.metaKey || e.ctrlKey) {
      setRanges((prev) => [...prev, columnRect(i)]);
      anchorColRef.current = i;
    } else {
      setRanges([columnRect(i)]);
      anchorColRef.current = i;
    }
    setActive({ r: firstVisibleRow(), c: i });
    dragRef.current = "col";
    parentRef.current?.focus();
  };
  const { hint: headTip, hide: hideHeadTip, schedule: scheduleHeadTip } = useHoverHint<{
    x: number; y: number; comment?: string; text: string;
  }>(hintDelay);
  const showHeadTip = (i: number, e: React.MouseEvent<HTMLDivElement>) => {
    const col = cols[i];
    if (!hintDelay || e.buttons || !col) return hideHeadTip();
    scheduleHeadTip(e.currentTarget, (box) => {
      const sortIndex = sorts.findIndex(item => item.column === col.name && (item.columnIndex == null || item.columnIndex === i));
      const text = `${col.name} · ${col.typeName}${sortIndex >= 0 ? ` · ${t("data.sortPriority", { number: sortIndex + 1 })}` : ""}`;
      return { x: Math.max(8, Math.min(box.left, window.innerWidth - 328)), y: box.bottom + 4, comment: columnComments?.[col.name], text };
    });
  };

  const onHeaderMouseEnter = (i: number) => {
    if (dragRef.current !== "col" || anchorColRef.current == null) return;
    const current = columnRect(anchorColRef.current, i);
    setRanges(previous => [...previous.slice(0, -1), current]);
  };

  // ---- staged cell edits (grouped so one ⌘Z reverts a whole bulk action) ----
  const applyStaged = useCallback(
    (cells: { r: number; c: number; raw: string }[]): boolean => {
      if (!editable || cells.length === 0) return false;
      const parsed: { key: string; value: Cell; orig: Cell }[] = [];
      for (const { r, c, raw } of cells) {
        if (colOps.has(c)) {
          onEditError?.(t("edit.columnConflict"));
          return false;
        }
        const orig = rowAt(rows, r)?.[c];
        if (orig === undefined) return false;
        let value: Cell;
        try {
          value = parseEditedValue(raw, orig, { number: t("edit.validNumber"), boolean: t("edit.validBoolean") }, numericCols[c], nullableCols[c]);
        } catch (error) {
          onEditError?.(String(error));
          return false;
        }
        parsed.push({ key: cellKey(r, c), value, orig });
      }
      const items: UndoItem[] = parsed.map(({ key, orig }) => ({
        key,
        had: edits.has(key),
        value: edits.has(key) ? (edits.get(key) as Cell) : orig,
      }));
      undoRef.current.push({ kind: "cells", items });
      setEdits((prev) => {
        const next = new Map(prev);
        for (const { key, value, orig } of parsed) {
          if (cellsEqual(value, orig)) next.delete(key);
          else next.set(key, value);
        }
        return next;
      });
      return true;
    },
    [editable, edits, colOps, rows, onEditError, t, numericCols, nullableCols, setEdits, undoRef],
  );

  const columnSample = useCallback(
    (c: number): Cell => rows.find((row) => row[c] != null)?.[c] ?? rowAt(rows, 0)?.[c] ?? null,
    [rows],
  );

  const setColumnValue = (c: number, raw: string): boolean => {
    let value: Cell;
    try {
      value = parseEditedValue(raw, columnSample(c), { number: t("edit.validNumber"), boolean: t("edit.validBoolean") }, numericCols[c], nullableCols[c]);
    } catch (error) {
      onEditError?.(String(error));
      return false;
    }
    const clearedCells = [...edits].filter(([key]) => Number(key.split(":")[1]) === c);
    undoRef.current.push({
      kind: "col",
      column: c,
      had: colOps.has(c),
      value: colOps.has(c) ? (colOps.get(c) as Cell) : null,
      clearedCells,
    });
    setColOps((prev) => new Map(prev).set(c, value));
    if (clearedCells.length) {
      setEdits((prev) => {
        const next = new Map(prev);
        for (const [key] of clearedCells) next.delete(key);
        return next;
      });
    }
    return true;
  };

  /** All selected LOADED cells, addressed by loaded-row index (insert rows edit
   *  their own value store, so they are skipped here). */
  const selectedTargets = (raw: string) => {
    const out: { r: number; c: number; raw: string }[] = [];
    if (!bounds) return out;
    for (let pos = bounds.r0; pos <= bounds.r1; pos++) {
      const loaded = loadedAt(pos);
      if (loaded < 0) continue;
      for (let c = bounds.c0; c <= bounds.c1; c++) if (inSel(pos, c)) out.push({ r: loaded, c, raw });
    }
    return out;
  };

  // ---- added / deleted rows ----
  const parseForColumn = (raw: string, c: number): Cell => parseInsertValue(raw, numericCols[c]);
  const setInsertCell = (pos: number, c: number, raw: string) => {
    const row = inserts[insertAt(pos)];
    if (!row) return;
    undoRef.current.push({ kind: "insertCell", key: row.key, c, prev: row.values[c] });
    setInserts((prev) =>
      prev.map((rw) =>
        rw.key === row.key ? { ...rw, values: rw.values.map((v, ci) => (ci === c ? parseForColumn(raw, c) : v)) } : rw,
      ),
    );
  };
  // The context row may differ from the active end of a multi-row selection.
  const addRow = (anchor: number) => {
    if (!canChangeRows) return;
    const key = `ins-${insertSeq.current++}`;
    const loaded = loadedAt(anchor);
    const after = loaded >= 0 ? loaded : inserts[insertAt(anchor)]?.after ?? rows.length - 1;
    undoRef.current.push({ kind: "addRow", key });
    setInserts((prev) => [...prev, { key, after, values: cols.map(() => undefined) }]);
    scrollToKeyRef.current = key;
  };
  const deleteRows = (pos: number) => {
    if (!canChangeRows) return;
    if (isInsertRow(pos)) {
      const row = inserts[insertAt(pos)];
      if (!row) return;
      undoRef.current.push({ kind: "removeInsert", row, index: insertAt(pos) });
      setInserts((prev) => prev.filter((r) => r.key !== row.key));
      return;
    }
    const targets = new Set<number>();
    if (bounds) {
      for (let p = bounds.r0; p <= bounds.r1; p++) {
        const loaded = loadedAt(p);
        if (loaded < 0) continue;
        for (let c = bounds.c0; c <= bounds.c1; c++) {
          if (inSel(p, c)) {
            targets.add(loaded);
            break;
          }
        }
      }
    }
    const clicked = loadedAt(pos);
    if (clicked >= 0 && !targets.has(clicked)) targets.add(clicked);
    if (!targets.size) return;
    const unmarked = [...targets].filter((r) => !deletes.has(r));
    const allMarked = unmarked.length === 0;
    const indexes = allMarked ? [...targets] : unmarked;
    undoRef.current.push({ kind: allMarked ? "unmarkDelete" : "markDelete", indexes });
    setDeletes((prev) => {
      const next = new Set(prev);
      for (const r of indexes) {
        if (allMarked) next.delete(r);
        else next.add(r);
      }
      return next;
    });
  };

  const stageEdit = (pos: number, c: number, raw: string, fillSelection = false) => {
    // Opening and leaving an editor must never coerce blank text, the literal
    // "NULL", or an untouched INSERT default into a database NULL.
    if (!editing?.changed) {
      setEditing(null);
      return;
    }
    if (isInsertRow(pos)) {
      setInsertCell(pos, c, raw);
      setEditing(null);
      return;
    }
    if (fillSelection && columnUpdateActive && bounds) {
      setColumnValue(bounds.c0, raw);
      setEditing(null);
      return;
    }
    const loaded = loadedAt(pos);
    applyStaged(fillSelection ? selectedTargets(raw) : loaded >= 0 ? [{ r: loaded, c, raw }] : []);
    setEditing(null);
  };

  const clearSelection = () => {
    if (!editable || !bounds) return;
    if (columnUpdateActive) {
      setColumnValue(bounds.c0, "NULL");
      return;
    }
    applyStaged(selectedTargets("NULL"));
  };

  // ---- clipboard ----
  const copySelection = useCallback(() => {
    if (!bounds) return;
    void copyGrid(bounds, ranges, inSel, valueAt).catch(() => onEditError?.(t("edit.copyFailed")));
  }, [bounds, ranges, inSel, valueAt, onEditError, t]);

  // Serialize the selection within the configured row cap for a
  // read-only interpretation of the numbers.
  const askAiAboutSelection = () => {
    if (!bounds) return;
    const header: string[] = [];
    for (let c = bounds.c0; c <= bounds.c1; c++) header.push(cols[c]?.name ?? `col${c}`);
    const lastRow = Math.min(bounds.r1, bounds.r0 + usePreferences.getState().aiSampleRows - 1);
    const rows = [header.join("\t"), ...selectionTsvLines(bounds, lastRow, inSel, valueAt)];
    useAi.getState().seedAsk(
      `请解读下面这组查询结果(只读分析,不要改数据),用中文总结规律、异常或值得注意的点:\n\`\`\`\n${rows.join("\n")}\n\`\`\``,
    );
  };

  const pasteSelection = async (clipboardText?: string) => {
    if (!editable || !active || savingRef.current) return;
    const generation = ++pasteGeneration.current;
    const text = clipboardText ?? await readClipboardText();
    if (text === "" || generation !== pasteGeneration.current || savingRef.current) return;
    const mask = await copiedMask(text);
    if (generation !== pasteGeneration.current || savingRef.current) return;
    const matrix = parsePasteMatrix(text);
    const single = matrix.length === 1 && matrix[0].length === 1;

    if (single && columnUpdateActive && bounds) {
      setColumnValue(bounds.c0, matrix[0][0]);
      return;
    }
    if (single && multiCells) {
      applyStaged(selectedTargets(matrix[0][0]));
      return;
    }
    const targets: { r: number; c: number; raw: string }[] = [];
    // Validate the entire destination before staging any part of the paste.
    let outside = 0;
    let unloaded = 0;
    for (let i = 0; i < matrix.length; i++)
      for (let j = 0; j < matrix[i].length; j++) {
        if (mask && !inRanges(mask, i, j)) continue;
        const pos = active.r + i;
        const c = active.c + j;
        if (pos >= totalRows || c >= cols.length) { outside += 1; continue; }
        const loaded = loadedAt(pos);
        if (loaded < 0) { unloaded += 1; continue; }
        targets.push({ r: loaded, c, raw: matrix[i][j] });
      }
    if (outside || unloaded) {
      const why = [
        outside ? `${outside} 个超出了表格范围(行数或列数不够)` : "",
        unloaded ? `${unloaded} 个位于待保存的新行（保存新行后可批量粘贴）` : "",
      ].filter(Boolean).join(";");
      onEditError?.(`未粘贴：${outside + unloaded} 个格子无法写入。原因：${why}。`);
      return;
    }
    const lastR = Math.min(active.r + matrix.length - 1, totalRows - 1);
    const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
    const lastC = Math.min(active.c + width - 1, cols.length - 1);
    if (applyStaged(targets)) {
      const offset = (p: Pos) => ({ r: active.r + p.r, c: active.c + p.c });
      setRanges(mask?.map(rect => ({ a: offset(rect.a), b: offset(rect.b) })) ??
        [{ a: active, b: { r: lastR, c: lastC } }]);
    }
  };

  const save = useCallback(async () => {
    if (savingRef.current || !editable || dirtyCount === 0) return;
    savingRef.current = true;
    setCellMenu(null);
    setHeaderMenu(null);
    setGutterMenu(null);
    setCustomFilter(null);
    setSaving(true);
    try {
      const drafts: EditDraft[] = Array.from(edits, ([key, newValue]) => {
        const [row, column] = key.split(":").map(Number);
        return { row, column, oldValue: rowAt(rows, row)![column], newValue };
      });
      if (onSaveTable) {
        await onSaveTable({
          edits: drafts, columns: Array.from(colOps, ([column, value]) => ({ column, value })),
          inserts: inserts.map(row => row.values), deletes: [...deletes],
        });
      } else if (onSaveEdits) {
        await onSaveEdits(drafts);
      } else return;
      revertAll();
      if (inserts.length || deletes.size) {
        setRanges([]);
        setActive(null);
        anchorRef.current = null;
      }
    } catch (error) {
      if (!String(error).includes(CANCELLED)) onEditError?.(String(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [editable, dirtyCount, edits, colOps, inserts, deletes, onSaveEdits, onSaveTable, rows, onEditError, revertAll]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || savingRef.current) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "c") {
      copySelection();
      e.preventDefault();
      return;
    }
    if (editable && mod && e.key.toLowerCase() === "z") {
      undo();
      e.preventDefault();
      return;
    }
    if (editable && mod && e.key.toLowerCase() === "s") {
      void save();
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      dragRef.current = null;
      anchorRef.current = null;
      setRanges([]);
      setActive(null);
      return;
    }
    const moves: Record<string, Pos> = {
      ArrowUp: { r: -1, c: 0 }, ArrowDown: { r: 1, c: 0 },
      ArrowLeft: { r: 0, c: -1 }, ArrowRight: { r: 0, c: 1 },
    };
    const move = !e.altKey && !mod && e.key.startsWith("Arrow") ? moves[e.key] : undefined;
    if (move && totalRows && cols.length) {
      const start = active ?? { r: 0, c: 0 };
      const next = active ? {
        r: Math.max(0, Math.min(totalRows - 1, start.r + move.r)),
        c: Math.max(0, Math.min(cols.length - 1, start.c + move.c)),
      } : start;
      const anchor = e.shiftKey ? anchorRef.current ?? start : next;
      anchorRef.current = anchor;
      setActive(next);
      setRanges([{ a: anchor, b: next }]);
      reveal(next.r, next.c);
      e.preventDefault();
      return;
    }
    if (!active) return;
    if (editable && (e.key === "Delete" || e.key === "Backspace") && bounds) {
      clearSelection();
      e.preventDefault();
      return;
    }
    if (editable && e.key === "Enter") {
      setEditing({ r: active.r, c: active.c, value: cellText(valueAt(active.r, active.c)) });
      e.preventDefault();
      return;
    }
    if (editable && !mod && !e.altKey && e.key.length === 1) {
      setEditing({ r: active.r, c: active.c, value: e.key, changed: true });
      e.preventDefault();
    }
  };

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    rememberScroll(el);
    hideHeadTip();
    if (!onLoadMore || !el.clientHeight || loadingMore || suppressLoadRef.current) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 320) onLoadMore();
  };

  const openCellMenu = (r: number, c: number, e: React.MouseEvent) => {
    e.preventDefault();
    if (!inSel(r, c)) {
      setRanges([{ a: { r, c }, b: { r, c } }]);
      anchorRef.current = { r, c };
      setActive({ r, c });
    }
    setCellMenu({ x: e.clientX, y: e.clientY, colName: cols[c].name, c, value: valueAt(r, c) });
  };

  const closeMenus = useCallback(() => {
    setCellMenu(null);
    setHeaderMenu(null);
    setGutterMenu(null);
  }, []);

  return (
    <div className="grid-wrap" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}>
      <GridFilterBar filters={filters} onRemoveFilter={onRemoveFilter} onClearFilter={onClearFilter} />
      <div
        className={`grid ${editable ? "editable" : ""} ${multiCells ? "multi-selected" : ""}`}
        data-types={showTypes}
        data-column-lines={columnLines}
        ref={parentRef}
        tabIndex={0}
        inert={saving}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          if (event.target !== event.currentTarget || !editable || !active) return;
          event.preventDefault();
          void pasteSelection(event.clipboardData.getData("text/plain"));
        }}
        onScroll={handleScroll}
        style={{ position: "relative", inset: "auto", flex: 1, minHeight: 0 }}
      >
      <div className="grid-inner" style={{ width: contentWidth }}>
        <div className="grid-head">
          <div className="gh-gutter" style={{ width: gutterW }}>
            #
          </div>
          {visibleColumns.map(({ index: i, style }) => {
            const col = cols[i];
            const sortIndex = sorts.findIndex(item => item.column === col.name && (item.columnIndex == null || item.columnIndex === i));
            const sorted = sortIndex >= 0 ? sorts[sortIndex].dir : null;
            return (
              <div
                className={`gh-cell selectable ${sorted ? "sorted" : ""} ${colSelected(i) ? "colsel" : ""} ${active?.c === i ? "is-current" : ""}`}
                key={i}
                style={style}
                onMouseDown={(e) => { hideHeadTip(); onHeaderMouseDown(i, e); }}
                onMouseEnter={(e) => { onHeaderMouseEnter(i); showHeadTip(i, e); }}
                onMouseLeave={hideHeadTip}
                onContextMenu={(e) => {
                  e.preventDefault();
                  hideHeadTip();
                  setHeaderMenu({ x: e.clientX, y: e.clientY, c: i });
                  setHClip("");
                  void readClipboardText().then((text) => setHClip(text.trim()));
                }}
              >
                <span className="gh-label">
                  <span className="gh-name">{col.name}</span>
                  <span className="gh-type">{col.typeName}</span>
                </span>
                {sorted && <span className="gh-sort">{sorted === "asc" ? <ChevronUp size={13} /> : <ChevronDown size={13} />}<b>{sortIndex + 1}</b></span>}
                <div
                  className="col-resizer"
                  onPointerDown={(e) => { hideHeadTip(); startResize(i, e); }}
                  onMouseDown={(e) => e.stopPropagation()}
                />
              </div>
            );
          })}
        </div>

        <div style={{ height: totalRows * rowHeight, position: "relative" }}>
          {outline.map((edge, i) => (
            <span key={i} className="grid-selection-edge" aria-hidden="true" style={edge} />
          ))}
          {visibleRows.map((rowIndex) => {
            const loaded = loadedAt(rowIndex);
            const inserted = loaded < 0;
            const deleted = loaded >= 0 && deletes.has(loaded);
            return (
            <div
              className={`g-row ${stripes && rowIndex % 2 === 1 ? "alt" : ""} ${inserted ? "insert" : ""} ${deleted ? "delete" : ""}`}
              key={rowIndex}
              style={{ position: "absolute", top: rowIndex * rowHeight, left: 0, height: rowHeight, width: contentWidth }}
            >
              <div
                className={`g-gutter${active?.r === rowIndex ? " is-current" : ""}`}
                style={{ width: gutterW }}
                title={inserted ? "" : String(loaded + 1)}
                onMouseDown={(e) => {
                  if (e.button === 2) return;
                  selectRow(rowIndex, e);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (!inSel(rowIndex, 0)) selectRow(rowIndex);
                  if (canChangeRows) setGutterMenu({ x: e.clientX, y: e.clientY, vi: rowIndex });
                }}
              >
                {inserted ? "＋" : loaded + 1}
              </div>
              {visibleColumns.map(({ index: ci, style }) => {
                const dirty = loaded >= 0 && (colOps.has(ci) || (edits.size > 0 && edits.has(cellKey(loaded, ci))));
                const { cls, text } = classify(valueAt(rowIndex, ci));
                const selected = inSel(rowIndex, ci);
                const isFocus = active?.r === rowIndex && active?.c === ci;
                const isEditing = editing?.r === rowIndex && editing.c === ci;
                return (
                  <div
                    key={ci}
                    className={`g-cell ${cls} ${numericRight && numericCols[ci] ? "right" : ""} ${selected ? "selected" : ""} ${isFocus ? "focus" : ""} ${dirty ? "dirty" : ""}`}
                    style={style}
                    title={!isEditing && text.length > 40 ? text : undefined}
                    onMouseDown={(e) => onCellMouseDown(rowIndex, ci, e)}
                    onMouseEnter={() => onCellMouseEnter(rowIndex, ci)}
                    onDoubleClick={() => {
                      if (editable && !savingRef.current) {
                        setActive({ r: rowIndex, c: ci });
                        setEditing({ r: rowIndex, c: ci, value: cls === "null" ? "" : text });
                      }
                    }}
                    onContextMenu={(e) => openCellMenu(rowIndex, ci, e)}
                  >
                    {isEditing ? (
                      <input
                        className="cell-editor"
                        value={editing.value}
                        autoFocus
                        onFocus={() => { commitGuardRef.current = false; }}
                        onChange={(event) => setEditing({ ...editing, value: event.target.value, changed: true })}
                        onBlur={() => {
                          if (commitGuardRef.current) {
                            commitGuardRef.current = false;
                            return;
                          }
                          stageEdit(rowIndex, ci, editing.value, multiCells);
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                          if (event.key === "Enter") {
                            commitGuardRef.current = true;
                            stageEdit(rowIndex, ci, editing.value, multiCells);
                          }
                          if (event.key === "Escape") {
                            commitGuardRef.current = true;
                            setEditing(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="g-cell-text">{cls === "null" ? nullText : text}</span>
                    )}
                  </div>
                );
              })}
            </div>
            );
          })}
        </div>
      </div>
      </div>

      <ResultGridOverlays
        cols={cols}
        numericCols={numericCols}
        sorts={menuSort ?? sorts}
        editable={editable}
        multiCells={multiCells}
        editing={editing !== null}
        bounds={bounds}
        columnUpdateActive={columnUpdateActive}
        summary={summary}
        aggFn={aggFn}
        onChangeAggFn={aggregate => updatePreferences({ aggregate })}
        aggFloat={aggFloat}
        dirtyCount={dirtyCount}
        colOpsCount={colOps.size}
        insertsCount={inserts.length}
        deletesCount={deletes.size}
        editsCount={edits.size}
        saving={saving}
        onRevertAll={revertAll}
        onSave={() => void save()}
        headTip={headTip}
        cellMenu={cellMenu}
        headerMenu={headerMenu}
        gutterMenu={gutterMenu}
        hClip={hClip}
        active={active}
        valueAt={valueAt}
        onCloseMenus={closeMenus}
        onAddRow={addRow}
        onDeleteRows={deleteRows}
        onCopySelection={copySelection}
        onPasteSelection={() => void pasteSelection()}
        onAskAi={askAiAboutSelection}
        onFilterByValue={onFilterByValue}
        hasFilter={hasFilter}
        onClearFilter={onClearFilter}
        onSortColumn={onSortColumn}
        onAddSortColumn={onAddSortColumn}
        onRemoveSortColumn={onRemoveSortColumn}
        onClearSort={onClearSort}
        customFilter={customFilter}
        onSetCustomFilter={setCustomFilter}
      />
    </div>
  );
}
