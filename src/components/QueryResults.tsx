import { createPortal } from "react-dom";
import { useConfirm } from "./useConfirm";
import { usePreferences } from "../store/preferences";
import { usePaneCollapse } from "../hooks/usePaneCollapse";
import {
  Braces,
  ChevronDown,
  ChevronUp,
  Columns3,
  Copy,
  Download,
  FileSpreadsheet,
  Gauge,
  LineChart,
  Sparkles,
  TableProperties
} from "lucide-react";
import GridWindowEnabled from "./GridWindowContext";
import { lazy, Suspense, useContext, useEffect, useMemo, useState } from "react";
import { useAi } from "../features/ai/aiStore";
import { useI18n } from "../hooks/useI18n";
import { tryWriteClipboardText } from "../lib/clipboard";
import { exportResultFile, serializeResult } from "../lib/export";
import { applySortFilter, EMPTY_RESULT_VIEW, eqCells, reconcileResultView, rememberView, resultViewKey, type FilterOp, type ResultView } from "../lib/queryResultView";
import { matchesPreviewExecution } from "../lib/tableEditing";
import { useApp } from "../store/appStore";
import type { QueryTab } from "../store/appTypes";
import type { Cell } from "../types";
import ResultGrid from "./ResultGrid";
import { useResultViewport } from "./useGridViewport";
import SqlRunStatus from "./SqlRunStatus";
import TableStructure from "./TableStructure";

const ChartView = lazy(() => import("./ChartView"));
const ExplainPanel = lazy(() => import("./ExplainPanel"));


export default function QueryResults({ tab, height, collapsed = false }: { tab: QueryTab; height: number; collapsed?: boolean; }) {
  const { t } = useI18n();
  const { askConfirm, confirmDialog } = useConfirm();
  const confirmOriginal = (action: string) => askConfirm(t("query.exportOriginal"), action, action);
  const tabId = tab.id;
  const connection = useApp(state => state.meta[tab.connId]);
  const connKind = connection?.kind;
  const dirty = useApp(state => !!state.dirtyTabs[tab.id] || !!tab.savingEdits);
  const [views, setViews] = useState<Record<string, ResultView>>({});
  const [selectedSets, setSelectedSets] = useState<Record<string, number>>({});
  const executedSql = tab.executions[tab.activeExecutionIndex]?.sql ?? tab.sql;
  const executionKey = resultViewKey(executedSql, tab.activeExecutionIndex);
  const resultSetIndex = Math.min(selectedSets[executionKey] ?? 0, tab.result?.additionalResults?.length ?? 0);
  const viewKey = resultViewKey(executedSql, tab.activeExecutionIndex, resultSetIndex);
  const rawResult = resultSetIndex === 0 ? tab.result : tab.result?.additionalResults?.[resultSetIndex - 1];
  const gridKey = JSON.stringify([tabId, tab.connId, tab.database]) + viewKey;
  const viewport = useResultViewport(gridKey, tab.view === "grid" && !tab.error ? rawResult?.columns : undefined);
  const storedView = views[viewKey] ?? EMPTY_RESULT_VIEW;
  const view = rawResult ? reconcileResultView(storedView, rawResult) : storedView;
  const resultSort = view.sort;
  const resultFilters = view.filters;
  useEffect(() => {
    if (view !== storedView) setViews(previous => rememberView(previous, viewKey, view));
  }, [view, storedView, viewKey]);
  const changeView = (update: (current: ResultView) => ResultView) =>
    setViews(previous => {
      const current = previous[viewKey] ?? EMPTY_RESULT_VIEW;
      return rememberView(previous, viewKey, update(rawResult ? reconcileResultView(current, rawResult) : current));
    });
  const setResultSort = (sort: ResultView["sort"]) => changeView(current => ({ ...current, sort }));
  const setResultFilters = (update: ResultView["filters"] | ((current: ResultView["filters"]) => ResultView["filters"])) =>
    changeView(current => ({ ...current, filters: typeof update === "function" ? update(current.filters) : update }));
  const setResultSetIndex = (index: number) => {
    if (dirty) return;
    setSelectedSets(previous => rememberView(previous, executionKey, index));
  };
  // 从表打开的查询标签带着那张表的列信息,表头悬停时显示列注释
  const tableColumns = tab.tableContext?.columns;
  const columnComments = useMemo(() => tableColumns
    ? Object.fromEntries(tableColumns.filter((c) => c.comment?.trim()).map((c) => [c.name, c.comment!.trim()]))
    : undefined, [tableColumns]);
  const reportDirty = useMemo(() => (value: boolean) => useApp.getState().setTabDirty(tabId, value), [tabId]);
  // Editable rows must retain their original indexes and refer to the exact preview SQL.
  const editablePreview = (!tab.rolledBack || dirty) && !tab.running && resultSetIndex === 0 && !!tab.tableContext?.editable &&
    !!connection && connection === tab.resultConnection && tab.database === tab.tableContext.database &&
    tab.sql.trim() === tab.tableContext.previewSql.trim() &&
    matchesPreviewExecution(executedSql, tab.tableContext.previewSql, useApp.getState().meta[tab.connId]?.kind);
  // Preserve the original row indexes while a draft exists, even if changing
  // the SQL temporarily makes this preview read-only.
  const allowResultView = !editablePreview && !dirty;
  const { pane, bar } = usePaneCollapse(collapsed, height);
  const keepGrid = useContext(GridWindowEnabled);
  const result = useMemo(() => keepGrid && rawResult && allowResultView
    ? applySortFilter(rawResult, resultSort, resultFilters) : rawResult,
    [keepGrid, rawResult, allowResultView, resultSort, resultFilters]);
  return (
    <div
      ref={pane}
      className={`results${collapsed ? " collapsed" : ""}`}
      style={collapsed ? undefined : { height, flex: `0 0 ${height}px` }}
    >
      {confirmDialog && createPortal(confirmDialog, document.body)}
      {tab.executions.length > 1 && (
        <div className="execution-tabs">
          {tab.executions.map((execution, index) => (
            <button
              key={`${index}:${execution.sql.slice(0, 24)}`}
              disabled={dirty && tab.activeExecutionIndex !== index}
              className="result-control"
              aria-pressed={tab.activeExecutionIndex === index}
              onClick={() => useApp.getState().selectExecution(tab.id, index)}
              title={execution.sql}
            >
              <span className={`execution-dot ${execution.error ? "error" : execution.result ? "ok" : "pending"}`} />
              {t("query.result", { number: index + 1 })}
            </button>
          ))}
        </div>
      )}
      <div ref={bar} className="results-bar">
        {tab.rolledBack && <span className="muted" role="status">{t("tx.reviewRollback")}</span>}
        <div className="results-views">
          <button
            className="result-control"
            aria-pressed={tab.view === "grid"}
            onClick={() => useApp.getState().setTabView(tab.id, "grid")}
          >
            <TableProperties size={13} /> {t("query.grid")}
          </button>
          <button
            className="result-control"
            aria-pressed={tab.view === "chart"}
            onClick={() => useApp.getState().setTabView(tab.id, "chart")}
          >
            <LineChart size={13} /> {t("query.chart")}
          </button>
          {tab.tableContext && (
            <button
              className="result-control"
              aria-pressed={tab.view === "structure"}
              onClick={() => useApp.getState().setTabView(tab.id, "structure")}
            >
              <Columns3 size={13} /> {t("query.structure")}
            </button>
          )}
          {(tab.explainPlan || tab.explaining || tab.explainError || tab.view === "explain") && (
            <button
              className="result-control"
              aria-pressed={tab.view === "explain"}
              onClick={() => useApp.getState().setTabView(tab.id, "explain")}
            >
              <Gauge size={13} /> {t("query.explain")}
            </button>
          )}
        </div>

        {result && result.columns.length > 0 && (
          <div className="result-actions">
            <button
              type="button"
              className="result-control"
              disabled={tab.savingEdits}
              title={t("query.copyCsvTitle")}
              aria-label={t("query.copyCsv")}
              onClick={async () => {
                if (dirty && !await confirmOriginal(t("query.copyCsv"))) return;
                const copied = await tryWriteClipboardText(serializeResult(result, "csv", usePreferences.getState()));
                useApp.getState().showToast(copied
                  ? { kind: "success", text: t("query.csvCopied") }
                  : { kind: "error", text: "复制失败，请检查剪贴板访问权限" });
              }}
            >
              <Copy size={13} /> <span className="result-action-label">{t("query.copyCsv")}</span>
            </button>
            {([
              { format: "csv", label: t("query.exportCsv"), icon: Download, name: "CSV" },
              { format: "xlsx", label: t("query.exportXlsx"), icon: FileSpreadsheet, name: "Excel" },
              { format: "json", label: t("query.exportJson"), icon: Braces, name: "JSON" },
            ] as const).map(({ format, label, icon: Icon, name }) => (
              <button
                key={format}
                type="button"
                className="result-control"
                disabled={tab.savingEdits}
                title={label}
                aria-label={label}
                onClick={async () => {
                  try {
                    if (dirty && !await confirmOriginal(label)) return;
                    const path = await exportResultFile(result, format, tab.title, usePreferences.getState());
                    useApp.getState().showToast({
                      kind: "success",
                      text: path ? t("query.savedTo", { path }) : t("query.downloadStarted", { format: name }),
                    });
                  } catch (error) {
                    useApp.getState().showToast({ kind: "error", text: String(error) });
                  }
                }}
              >
                <Icon size={13} /> <span className="result-action-label">{label}</span>
              </button>
            ))}
          </div>
        )}

        <div className="results-meta">
          {result?.message && <span>{result.message}</span>}
          {result && result.columns.length > 0 && (
            <span>
              {t("query.rowCount", { count: result.rows.length.toLocaleString() })}
            </span>
          )}
          {result && <span>{result.elapsedMs} ms</span>}
          {result?.truncated && <span className="warn">{t("query.truncatedAt", { count: result.rows.length.toLocaleString() })}</span>}
        </div>
        <button
          className="icon-btn xs pane-toggle"
          title={collapsed ? "展开结果区" : "收起结果区"}
          aria-expanded={!collapsed}
          onClick={() => useApp.getState().setResultCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {!!tab.result?.additionalResults?.length && (
        <div className="result-set-tabs">
          {[tab.result, ...tab.result.additionalResults].map((_, index) => (
            <button key={index} type="button" className="result-control" aria-pressed={resultSetIndex === index}
              disabled={dirty && resultSetIndex !== index} onClick={() => setResultSetIndex(index)}>
              {t("query.result", { number: index + 1 })}
            </button>
          ))}
        </div>
      )}
      <div className="results-body" aria-busy={tab.running}>
        <SqlRunStatus tab={tab} />
        {tab.view === "explain" ? (
          <Suspense fallback={<div className="result-placeholder">{t("query.explainRunning")}</div>}>
            <ExplainPanel
              connId={tab.connId}
              database={tab.database}
              kind={connKind}
              plan={tab.explainPlan}
              loading={tab.explaining}
              error={tab.explainError}
            />
          </Suspense>
        ) : tab.view === "structure" && tab.tableContext ? (
          <TableStructure context={tab.tableContext} />
        ) : tab.error ? (
          <div className="result-error">
            <button
              className="btn sm"
              style={{ marginBottom: 10 }}
              onClick={() =>
                useAi.getState().seedAsk(
                  `下面这条 SQL 执行报错了,帮我分析原因并给出修正后的只读 SQL:\n\`\`\`sql\n${executedSql}\n\`\`\`\n\n报错信息:\n${tab.error}`,
                )
              }
            >
              <Sparkles size={13} /> 让 AI 看这个报错
            </button>
            <div>{tab.error}</div>
          </div>
        ) : !result ? (
          <div className="result-placeholder">
            {!tab.running && t("query.runToSee")}
          </div>
        ) : result.columns.length === 0 ? (
          <div className="result-placeholder">{result.message ?? t(result.rowsAffected == null ? "query.emptyResult" : "query.statementExecuted")}</div>
        ) : tab.view === "chart" ? (
          <Suspense fallback={<div className="result-placeholder">{t("query.loadingChart")}</div>}>
            <ChartView
              result={result}
              chartX={tab.chartX}
              chartY={tab.chartY}
              onChange={(patch) => useApp.getState().setChart(tab.id, patch)}
            />
          </Suspense>
        ) : (
          <ResultGrid
            key={gridKey}
            {...viewport}
            result={result}
            columnComments={columnComments}
            editable={editablePreview}
            onDirtyChange={reportDirty}
            onSaveEdits={(edits) => useApp.getState().saveResultEdits(tab.id, edits)}
            onEditError={(text) => useApp.getState().showToast({ kind: "error", text })}
            {...(!allowResultView
              ? {}
              : {
                sort: resultSort,
                onSortColumn: (column: string, dir: "asc" | "desc", columnIndex: number) => setResultSort({ column, dir, columnIndex }),
                onClearSort: () => setResultSort(null),
                onFilterByValue: (column: string, value: Cell, op: FilterOp, columnIndex: number) =>
                  setResultFilters((f) =>
                    f.some((x) => x.column === column && x.columnIndex === columnIndex && x.op === op && eqCells(x.value, value))
                      ? f
                      : [...f, { column, columnIndex, op, value }],
                  ),
                onClearFilter: () => setResultFilters([]),
                hasFilter: resultFilters.length > 0,
                filters: resultFilters,
                onRemoveFilter: (i: number) => setResultFilters((f) => f.filter((_, idx) => idx !== i)),
              })}
          />
        )}
      </div>
    </div>
  );
}
