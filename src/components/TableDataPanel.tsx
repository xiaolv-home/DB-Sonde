import { translate } from "../i18n";
import { RowPages, refreshLimit } from "../lib/rowPages";
import { ROW_H } from "./resultGridModel";
import { useWorkspaceReady } from "./WorkspaceOpening";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Filter, Info, Loader2, Upload, X } from "lucide-react";
import { api } from "../lib/api";
import {
  buildCountQuery,
  buildDataQuery,
  quoteIdent,
  sqlLiteral,
  andWhere,
  checkWhereClause,
} from "../lib/sql";
import { planTableWrite, supportsAtomicWrites, type GridChanges } from "../lib/tableWrite";
import { useConfirm } from "./useConfirm";
import { exportResultFile } from "../lib/export";
import { exportTableData, TABLE_EXPORT_MAX_ROWS, type TableExportSelection } from "../lib/tableExport";
import { useApp, type TableTab, type Toast } from "../store/appStore";
import type {
  Cell,
  ColumnInfo,
  ColumnMeta,
  DbKind,
} from "../types";
import type { CaptureViewport, GridViewport } from "./useGridViewport";
import ResultGrid, { type FilterOp, type GridSort } from "./ResultGrid";
import { useI18n } from "../hooks/useI18n";

const TableExportDialog = lazy(() => import("./TableExportDialog"));
const DataImportDialog = lazy(() => import("./DataImportDialog"));

const PAGE_SIZES = [100, 200, 500, 1000];

interface DataPanelProps {
  engine?: string | null;
  tab: TableTab;
  kind?: DbKind;
  columns: ColumnInfo[];
  columnsReady: boolean;
  editable: boolean;
  editHint: string;
  reloadKey: number;
  onDirtyChange: (dirty: boolean) => void;
}

/** Self-contained data browser: server-side WHERE + ORDER BY + keyset paging
 *  with infinite scroll, a DBeaver-style right-click filter menu, and inline
 *  staged editing. */
export default function DataPanel({ tab, engine, kind, columns, columnsReady, editable, editHint, reloadKey, onDirtyChange }: DataPanelProps) {
  const { t } = useI18n();
  const nullableColumns = useMemo(() => Object.fromEntries(columns.map((c) => [c.name, c.nullable])), [columns]);
  /* 按主键排是为了翻页稳定(见 buildDataQuery 的 stableBy)。用拼好的字符串当依赖:
     列信息刷新一次就是新数组,拿数组当依赖会让数据页重新从头加载,滚动位置和没保存的修改全丢。 */
  const primaryKeyId = columns.filter((c) => c.isPrimaryKey).map((c) => c.name).join("\u0001");
  const primaryKey = useMemo(() => (primaryKeyId ? primaryKeyId.split("\u0001") : []), [primaryKeyId]);
  const columnComments = useMemo(() => Object.fromEntries(columns.filter((c) => c.comment?.trim()).map((c) => [c.name, c.comment!.trim()])), [columns]);
  const [pageSize, setPageSize] = useState(() => {
    const stored = Number(localStorage.getItem("dataPageSize"));
    return PAGE_SIZES.includes(stored) ? stored : 200;
  });
  const [rows, setRows] = useState(() => new RowPages());
  const [cols, setCols] = useState<ColumnMeta[]>([]);
  const [orderBy, setOrderBy] = useState<GridSort[]>([]);
  const [whereApplied, setWhereApplied] = useState("");
  const [whereInput, setWhereInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<{ message: string; mode: "reset" | "more" | "refresh" }>();
  const [dirty, setDirty] = useState(false);
  const { askConfirm, confirmDialog } = useConfirm();
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const rowsRef = useRef(rows);
  const colsRef = useRef(cols);
  const reqRef = useRef(0);
  const pendingRef = useRef(false);
  const captureViewport = useRef<CaptureViewport>(null);
  const [grid, setGrid] = useState<{ epoch: number; viewport?: GridViewport }>({ epoch: 0 });
  useWorkspaceReady(!loading);
  useEffect(() => () => { reqRef.current++; pendingRef.current = false; }, []);


  const load = useCallback(
    async (mode: "reset" | "more" | "refresh") => {
      if (mode === "more" && pendingRef.current) return;
      const reqId = ++reqRef.current;
      pendingRef.current = true;
      const base = mode === "more" ? rowsRef.current : new RowPages();
      const position = mode === "refresh" ? captureViewport.current?.(colsRef.current) : undefined;
      const limit = mode === "refresh" ? refreshLimit(pageSize, rowsRef.current.length,
        position && Math.floor(position.top / ROW_H)) : pageSize;
      if (mode !== "more") setLoading(true);
      else setLoadingMore(true);
      setError(undefined);
      try {
        const sql = buildDataQuery(kind, tab.database, tab.schema, tab.table, {
          where: whereApplied,
          orderBy,
          stableBy: primaryKey,
          limit: limit + 1,
          offset: base.length,
        });
        const res = await api.runQuery(tab.connId, tab.database, sql, limit + 1);
        if (reqId !== reqRef.current) return;
        const page = res.rows.slice(0, limit);
        if (mode === "more" && (res.columns.length !== colsRef.current.length ||
          res.columns.some((column, i) => column.name !== colsRef.current[i].name || column.typeName !== colsRef.current[i].typeName))) {
          throw new Error(translate(useApp.getState().language, "data.shapeChanged"));
        }
        const next = base.append(page);
        rowsRef.current = next;
        setRows(next);
        if (mode !== "more") {
          colsRef.current = res.columns;
          setCols(res.columns);
          // 新结果仍单独挂载,不复用旧行的选区或撤销记录。手动刷新只保留浏览位置和列宽。
          const viewport = mode === "refresh" ? captureViewport.current?.(res.columns) : undefined;
          setGrid(previous => ({ epoch: previous.epoch + 1, viewport }));
        }
        setHasMore(res.rows.length > limit || res.truncated);
        return true;
      } catch (e) {
        if (reqId !== reqRef.current) return;
        setError({ message: String(e), mode });
        if (mode === "reset") setHasMore(false);
      } finally {
        if (reqId === reqRef.current) {
          pendingRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [kind, tab.connId, tab.database, tab.schema, tab.table, whereApplied, orderBy, pageSize, primaryKey],
  );

  useEffect(() => {
    if (!columnsReady) return;
    void load("reset");
  }, [columnsReady, load]);

  /* 只认 reloadKey —— 它是外面「请求刷新一次」时自增的计数器。load 的身份会随
     筛选/排序/分页变,列信息刷新一次就是新数组,列进依赖的话每改一次条件就额外多刷一次。 */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (reloadKey > 0 && columnsReady) void load("refresh"); }, [reloadKey]);

  const result = useMemo(() => ({ columns: cols, rows }), [cols, rows]);

  const guardDataShapeChange = (change: () => void) => {
    if (dirty) {
      useApp.getState().showToast({ kind: "error", text: t("edit.saveBeforeDataChange") });
      return;
    }
    change();
  };

  const sortColumn = (column: string, dir: "asc" | "desc") =>
    guardDataShapeChange(() => setOrderBy([{ column, dir }]));

  const addSortColumn = (column: string, dir: "asc" | "desc") =>
    guardDataShapeChange(() => setOrderBy((current) => {
      const index = current.findIndex((item) => item.column === column);
      if (index < 0) return [...current, { column, dir }];
      return current.map((item, itemIndex) => itemIndex === index ? { column, dir } : item);
    }));

  const removeSortColumn = (column: string) =>
    guardDataShapeChange(() => setOrderBy((current) => current.filter((item) => item.column !== column)));

  const applyFilter = (clause: string) => {
    // 过滤条件会原样拼进 SELECT / COUNT / 整列 UPDATE,先确认它只是一个条件(见 checkWhereClause)
    const problem = clause.trim() ? checkWhereClause(clause.trim(), kind) : null;
    if (problem) { useApp.getState().showToast({ kind: "error", text: problem }); return; }
    guardDataShapeChange(() => {
      setWhereInput(clause);
      setWhereApplied(clause);
    });
  };

  const clearFilter = () => {
    guardDataShapeChange(() => {
      setWhereInput("");
      setWhereApplied("");
    });
  };

  /** AND a new clause onto the current WHERE (so multiple menu filters stack). */
  const andFilter = (clause: string) => applyFilter(andWhere(whereApplied, clause));

  const filterByValue = (colName: string, value: Cell, op: FilterOp) => {
    const col = quoteIdent(kind, colName);
    if (value === null || value === undefined) {
      andFilter(op === "<>" ? `${col} IS NOT NULL` : `${col} IS NULL`);
    } else if (op === "like") {
      andFilter(`${col} LIKE ${sqlLiteral(`%${String(value)}%`, kind)}`);
    } else {
      andFilter(`${col} ${op} ${sqlLiteral(value, kind)}`);
    }
  };

  const changePageSize = (size: number) => {
    guardDataShapeChange(() => {
      localStorage.setItem("dataPageSize", String(size));
      setPageSize(size);
    });
  };

  const handleDirtyChange = useCallback((next: boolean) => {
    setDirty(next);
    onDirtyChange(next);
  }, [onDirtyChange]);

  const saveTable = async (changes: GridChanges) => {
    useApp.getState().setTabTask(tab.id, true);
    try {
      await submit(changes);
    } finally {
      useApp.getState().setTabTask(tab.id, false);
    }
  };

  const submit = async (changes: GridChanges) => {
    const state = useApp.getState();
    const connection = state.meta[tab.connId];
    if (!connection) throw new Error(t("query.notConnected"));
    const transactional = supportsAtomicWrites(kind, connection.manualTransactions, engine);
    const plan = planTableWrite({ ...tab, kind, transactional }, columns, result, whereApplied, changes, t);
    const prompts: string[] = [];
    if (plan.assignments.length) {
      const sql = buildCountQuery(kind, tab.database, tab.schema, tab.table, whereApplied);
      const count = await api.runQuery(tab.connId, tab.database, sql, 1);
      const sets = plan.assignments.map(op => op.column + " = " + (op.value ?? "NULL")).join("\n");
      const filter = whereApplied ? t("data.filterWhere", { where: whereApplied }) : t("data.filterAllRows");
      prompts.push(t("data.confirmColumnUpdate", { table: tab.table, sets, filter, rows: String(count.rows[0]?.[0] ?? "?") }));
    }
    if (changes.deletes.length || changes.inserts.length) {
      prompts.push(t("data.confirmRowChanges", { table: tab.table, adds: changes.inserts.length, dels: changes.deletes.length }));
    }
    if (!transactional && plan.statements.length + plan.bound.length > 1) prompts.push(t("edit.nonAtomic"));
    if (prompts.length && !await askConfirm(prompts.join("\n\n"), t("edit.reviewBatch"))) {
      throw new Error("__update_cancelled__");
    }
    const current = useApp.getState();
    if (current.meta[tab.connId] !== connection || current.autocommit[tab.connId] !== state.autocommit[tab.connId]) {
      throw new Error(t("query.connectionChanged"));
    }
    const count = plan.bound.length
      ? await api.applyCellEdits(plan.bound)
      : await api.runStatements(tab.connId, tab.database, plan.statements, plan.expect);
    const refreshed = await load("refresh");
    const text = !refreshed ? t("edit.reloadFailed") : state.autocommit[tab.connId] === false
      ? t("edit.manualPending") : t("edit.writeCount", { count });
    useApp.getState().showToast({ kind: refreshed ? "success" : "warn", text });
  };

  async function exportFile(format: "csv" | "xlsx", selection: TableExportSelection): Promise<Toast> {
    setExporting(true);
    try {
      const outcome = await exportTableData({
        kind, database: tab.database, schema: tab.schema, table: tab.table,
        orderBy, stableBy: primaryKey, selection,
        run: (sql, maxRows) => api.runQuery(tab.connId, tab.database, sql, maxRows),
        save: result => exportResultFile(result, format, selection.where ? `${tab.table}-筛选` : tab.table),
      });
      if (outcome.kind === "empty") return { kind: "info", text: t("data.exportEmpty") };
      if (outcome.kind === "tooMany") return { kind: "warn", text: t("data.exportTooMany", {
        count: outcome.count.toLocaleString(), max: TABLE_EXPORT_MAX_ROWS.toLocaleString(),
      }) };
      return { kind: "success", text: outcome.path
        ? t("data.exported", { count: outcome.count.toLocaleString(), path: outcome.path })
        : t("query.downloadStarted", { format: format === "csv" ? "CSV" : "Excel" }) };
    } catch (error) {
      return { kind: "error", text: String(error) };
    } finally {
      setExporting(false);
    }
  }

  async function startExport(format: "csv" | "xlsx") {
    if (exporting) return;
    const title = t(format === "csv" ? "query.exportCsv" : "query.exportXlsx");
    if (dirty && !(await askConfirm(t("data.exportDirty"), title))) return;
    if (format === "xlsx") setExportOpen(true);
    else useApp.getState().showToast(await exportFile(format, { where: whereApplied }));
  }

  return (
    <div className="data-panel">
      <div className="data-toolbar">
        <div className="data-where">
          <Filter size={13} />
          <input
            value={whereInput}
            onChange={(e) => setWhereInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyFilter(whereInput.trim());
            }}
            placeholder={t("data.wherePlaceholder")}
            aria-label={t("data.wherePlaceholder")}
            spellCheck={false}
          />
          {whereApplied && (
            <button type="button" className="icon-btn" onClick={clearFilter} title={t("data.clearFilter")} aria-label={t("data.clearFilter")}>
              <X size={13} />
            </button>
          )}
        </div>
        {/* 编辑说明收进一个小图标,鼠标停上去看 —— 这行只留过滤框和分页 */}
        <span className="data-hint-icon" title={editHint} aria-label={editHint}>
          <Info size={14} />
        </span>
        <div className="data-pagination">
          <select value={pageSize} aria-label={t("data.perPage")} onChange={(e) => changePageSize(Number(e.target.value))}>
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>{t("data.perPageOption", { n })}</option>
            ))}
          </select>
          <span className="data-rowcount">
            {t("query.rowCount", { count: `${rows.length.toLocaleString()}${hasMore ? "+" : ""}` })}
          </span>
        </div>
        <div className="data-transfer">
          {tab.objectKind === "table" && (
            <button className="btn ghost sm" onClick={() => guardDataShapeChange(() => setImportOpen(true))} disabled={exporting}
              title={t("import.button")} aria-label={t("import.button")}>
              <Upload size={14} /> <span>{t("import.button")}</span>
            </button>
          )}
          <button className="btn ghost sm" onClick={() => void startExport("csv")} disabled={exporting || cols.length === 0}
            title={t("query.exportCsv")} aria-label={t("query.exportCsv")}>
            {exporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />} <span>{t("query.exportCsv")}</span>
          </button>
          <button className="btn ghost sm" onClick={() => void startExport("xlsx")} disabled={exporting || cols.length === 0}
            title={t("query.exportXlsx")} aria-label={t("query.exportXlsx")}>
            {exporting ? <Loader2 size={14} className="spin" /> : <FileSpreadsheet size={14} />} <span>{t("query.exportXlsx")}</span>
          </button>
        </div>
      </div>

      <div className="data-grid-area" aria-busy={loading || loadingMore}>
        {loading && cols.length === 0 ? (
          <div className="object-state"><Loader2 size={18} className="spin" /> {t("inspector.loadingRows")}</div>
        ) : error && cols.length === 0 ? (
          <div className="object-state error">{error.message}
            <button className="btn sm" onClick={() => void load(error.mode)}>{t("action.refresh")}</button>
          </div>
        ) : (
          <>
            <ResultGrid
              key={grid.epoch}
              initialViewport={grid.viewport}
              captureViewport={captureViewport}
              result={result}
              editable={editable && !loading && (!error || error.mode === "more")}
              onSaveTable={saveTable}
              onEditError={(text) => useApp.getState().showToast({ kind: "error", text })}
              nullableColumns={nullableColumns}
              columnComments={columnComments}
              onDirtyChange={handleDirtyChange}
              sort={orderBy}
              onSortColumn={sortColumn}
              onAddSortColumn={addSortColumn}
              onRemoveSortColumn={removeSortColumn}
              onClearSort={() => guardDataShapeChange(() => setOrderBy([]))}
              onFilterByValue={filterByValue}
              onClearFilter={clearFilter}
              hasFilter={!!whereApplied}
              onLoadMore={hasMore && !loading && !error && !dirty ? () => void load("more") : undefined}
              loadingMore={loadingMore}
            />
            {loading && (
              <div className="grid-refreshing" role="status">
                <Loader2 size={13} className="spin" /> {t("data.refreshingRows")}
              </div>
            )}
            {error && <div className="grid-refresh-error" role="alert">
              {error.message} <button className="btn sm" disabled={dirty && error.mode !== "more"} onClick={() => void load(error.mode)}>{t("action.refresh")}</button>
            </div>}
            {loadingMore && (
              <div className="grid-loadmore">
                <Loader2 size={13} className="spin" /> {t("grid.loadingMore")}
              </div>
            )}
          </>
        )}
      </div>

      {confirmDialog}
      {exportOpen && (
        <Suspense fallback={null}>
          <TableExportDialog
            table={tab.table} kind={kind} initialWhere={whereApplied} busy={exporting}
            columns={cols.map(c => ({ ...c, comment: typeof columnComments[c.name] === "string" ? columnComments[c.name] : undefined }))}
            onClose={() => setExportOpen(false)}
            onExport={async selection => {
              const message = await exportFile("xlsx", selection);
              if (message.kind !== "success") return message.text;
              useApp.getState().showToast(message);
            }}
          />
        </Suspense>
      )}
      {importOpen && (
        <Suspense fallback={null}>
          <DataImportDialog
            connId={tab.connId}
            database={tab.database}
            schema={tab.schema}
            initialTable={tab.table}
            onClose={() => {
              setImportOpen(false);
              void load("refresh");
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
