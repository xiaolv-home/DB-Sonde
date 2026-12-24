import { pageSizes } from "../lib/preferenceModel";
import { updatePreferences, usePreferences } from "../store/preferences";
import { useWorkspaceReady } from "./WorkspaceOpening";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { Download, FileSpreadsheet, Filter, Info, Loader2, Upload, X } from "lucide-react";
import { api } from "../lib/api";
import {
  buildCountQuery,
  buildValueFilter,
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
  DbKind,
} from "../types";
import { useTableRows } from "./useTableRows";
import ResultGrid, { type FilterOp, type GridSort } from "./ResultGrid";
import { useI18n } from "../hooks/useI18n";

const TableExportDialog = lazy(() => import("./TableExportDialog"));
const DataImportDialog = lazy(() => import("./DataImportDialog"));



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
  // Subscribe only when opening a table. A settings change must not reload an edited page.
  const [pageSize, setPageSize] = useState(() => usePreferences.getState().pageSize);
  const [orderBy, setOrderBy] = useState<GridSort[]>([]);
  const [whereApplied, setWhereApplied] = useState("");
  const [whereInput, setWhereInput] = useState("");
  const [dirty, setDirty] = useState(false);
  const { askConfirm, confirmDialog } = useConfirm();
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const { page, loading, loadingMore, error, matchesCriteria, load, captureViewport } = useTableRows(
    tab, kind, { where: whereApplied, orderBy, pageSize, primaryKey }, columnsReady, reloadKey,
  );
  const { rows, columns: cols, hasMore } = page;
  const exportDisabled = exporting || !cols.length || !matchesCriteria;
  useWorkspaceReady(!loading);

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
      if (error?.mode === "reset" && clause === whereApplied) void load("reset");
      else setWhereApplied(clause);
    });
  };

  const clearFilter = () => {
    guardDataShapeChange(() => {
      setWhereInput("");
      setWhereApplied("");
    });
  };

  /** AND a new clause onto the current WHERE (so multiple menu filters stack). */
  const filterByValue = (colName: string, value: Cell, op: FilterOp, columnIndex: number) => {
    try {
      const clause = buildValueFilter(kind, colName, value, op, cols[columnIndex]?.typeName);
      applyFilter(andWhere(whereApplied, clause));
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: String(error) });
    }
  };

  const changePageSize = (size: number) => {
    const next = pageSizes.find(option => option === size);
    if (!next) return;
    guardDataShapeChange(() => {
      updatePreferences({ pageSize: next });
      setPageSize(next);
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
    const plan = planTableWrite({ ...tab, kind, transactional }, columns, page, whereApplied, changes, t);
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
      const options = usePreferences.getState();
      const outcome = await exportTableData({
        kind, database: tab.database, schema: tab.schema, table: tab.table,
        orderBy, stableBy: primaryKey, selection,
        run: (sql, maxRows) => api.runQuery(tab.connId, tab.database, sql, maxRows),
        save: result => exportResultFile(result, format, selection.where ? `${tab.table}-筛选` : tab.table, options),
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
    if (exportDisabled) return;
    const title = t(format === "csv" ? "query.exportCsv" : "query.exportXlsx");
    if (dirty && !(await askConfirm(t("data.exportDirty"), title, title))) return;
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
            {pageSizes.map((n) => (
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
          <button className="btn ghost sm" onClick={() => void startExport("csv")} disabled={exportDisabled}
            title={t("query.exportCsv")} aria-label={t("query.exportCsv")}>
            {exporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />} <span>{t("query.exportCsv")}</span>
          </button>
          <button className="btn ghost sm" onClick={() => void startExport("xlsx")} disabled={exportDisabled}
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
              key={page.epoch}
              initialViewport={page.viewport}
              captureViewport={captureViewport}
              result={page}
              editable={editable && matchesCriteria && !loading && (!error || error.mode === "more")}
              onSaveTable={saveTable}
              onEditError={(text) => useApp.getState().showToast({ kind: "error", text })}
              nullableColumns={nullableColumns}
              columnComments={columnComments}
              onDirtyChange={handleDirtyChange}
              sort={page.criteria?.orderBy}
              menuSort={orderBy}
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
              <span>{!matchesCriteria && t("data.previousRows")}{error.message}</span>
              <button className="btn sm" disabled={dirty && error.mode !== "more"} onClick={() => void load(error.mode)}>{t("action.refresh")}</button>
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
            onClose={() => setImportOpen(false)}
            onWrite={(table, completed) => {
              // Successful imports already refresh the target via openTableInspector.
              if (!completed && table === tab.table) void load("refresh");
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
