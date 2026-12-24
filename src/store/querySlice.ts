import { usePreferences } from "./preferences";
import { executeQueryScript } from "../lib/queryExecution";
import { translate } from "../i18n";
import { api } from "../lib/api";
import { buildCompletionCatalog } from "../lib/catalog";
import { buildExplainSql, parseExplainPlan, resolveExplainTargetSql } from "../lib/explainPlan";
import { recordQueryHistory } from "../lib/queryHistory";
import { splitSqlStatements, stripLeadingComments } from "../lib/sql";
import { planTableWrite, supportsAtomicWrites } from "../lib/tableWrite";
import { matchesPreviewExecution } from "../lib/tableEditing";
import type { EditDraft, QueryResult } from "../types";
import type { AppSlice } from "./appTypes";
import { catalogKey, connKey } from "./stateKeys";

/** 编辑器单条查询最多拿回来的行数。
 *  以前不设上限:实测 30 万行×21 列就要 1.5GB 内存、往界面推 71MB;
 *  89 万行×49 列的大表会推约 500MB,界面直接卡死或闪退。超出时后端只读到这里就停,
 *  结果标记为已截断,界面提示「只显示前 N 行」。 */
export const EDITOR_MAX_ROWS = 100_000;
type QuerySlice = AppSlice<
  | "catalogs"
  | "catalogLoading"
  | "loadCatalog"
  | "runTab"
  | "explainTab"
  | "stopTab"
  | "selectExecution"
  | "saveResultEdits"
  | "createDemo"
>;

export const createQuerySlice: QuerySlice = (set, get) => {
  const historyWarning = () => get().showToast({ kind: "warn", text: translate(get().language, "history.failure") });
  const runs = new Map<string, object>();
  /** 每个标签当前正在跑的那一条语句(停止按钮要知道去取消谁) */
  const activeStatement = new Map<string, { connId: string; database?: string; runId: string }>();
  const catalogRequests = new Map<string, { meta: NonNullable<ReturnType<typeof get>["meta"][string]> }>();
  return ({
    catalogs: {},
    catalogLoading: {},
    async loadCatalog(connId, database, force = false) {
      const key = catalogKey(connId, database);
      const meta = get().meta[connId];
      if (!meta || (!force && (get().catalogs[key] || catalogRequests.get(key)?.meta === meta))) return;
      const request = { meta };
      catalogRequests.set(key, request);
      set((s) => ({ catalogLoading: { ...s.catalogLoading, [key]: true } }));
      try {
        const catalog = await buildCompletionCatalog(connId, meta, database);
        if (catalogRequests.get(key) === request && get().meta[connId] === meta) {
          set((s) => ({ catalogs: { ...s.catalogs, [key]: catalog } }));
        }
      }
      catch (error) {
        console.warn("Could not build SQL completion catalog:", error);
      }
      finally {
        if (catalogRequests.get(key) === request) {
          catalogRequests.delete(key);
          set((s) => ({ catalogLoading: { ...s.catalogLoading, [key]: false } }));
        }
      }
    },
    async runTab(tabId) {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== "query" || tab.running || tab.explaining || tab.savingEdits)
        return;
      if (get().dirtyTabs[tabId]) {
        get().showToast({ kind: "warn", text: translate(get().language, "query.saveEditsBeforeRun") });
        return;
      }
      if (!get().meta[tab.connId]) {
        get().showToast({ kind: "error", text: translate(get().language, "query.notConnected") });
        return;
      }
      const connection = get().meta[tab.connId];
      const source = tab.selectedSql?.trim() || tab.sql.trim();
      // 按这个连接的方言拆 —— 反斜杠是不是转义各家不一样,拆错了执行列表就跟实际跑的对不上
      const statements = splitSqlStatements(source, connection?.kind);
      if (statements.length === 0)
        return;
      set((s) => ({
        tabs: s.tabs.map((t) => t.id === tabId && t.kind === "query"
          ? {
            ...t,
            running: true,
            followExecution: true,
            runProgress: { startedAt: Date.now(), currentIndex: 0, total: statements.length },
            result: undefined,
            resultConnection: connection,
            rolledBack: false,
            error: undefined,
            executions: statements.map((sql) => ({ sql })),
            activeExecutionIndex: 0,
          }
          : t),
      }));
      // A script keeps one row limit. Privacy may tighten while it runs, never loosen.
      const { queryLimit, history } = usePreferences.getState();
      const maxRows = Math.min(queryLimit, EDITOR_MAX_ROWS);
      const owner = {};
      runs.set(tabId, owner);
      const isCurrent = () => runs.get(tabId) === owner && get().tabs.some(t => t.id === tabId && t.kind === "query");
      let refreshMetadata = false;
      try {
        await executeQueryScript(statements, {
          execute: async sql => {
            const startedAt = Date.now();
            try {
              let res: QueryResult;
              if (tab.readOnly) {
                res = await api.runReadOnlyQuery(tab.connId, tab.database, sql, Math.min(maxRows, 10_000));
              } else {
                // 只许字母数字和 -:后端拿它拼进注释标记,停止时按标记找到这条语句
                const runId = crypto.randomUUID();
                activeStatement.set(tabId, { connId: tab.connId, database: tab.database, runId });
                res = await api.runQuery(tab.connId, tab.database, sql, maxRows, runId)
                  .finally(() => { if (activeStatement.get(tabId)?.runId === runId) activeStatement.delete(tabId); });
              }
              if (!tab.readOnly && /^(?:CREATE|ALTER|DROP|RENAME)\b/i.test(stripLeadingComments(sql))) {
                refreshMetadata = true;
              }
              if (history !== "off" && usePreferences.getState().history !== "off") void recordQueryHistory({
                sql,
                connId: tab.connId,
                connName: tab.connName,
                database: tab.database,
                executedAt: startedAt,
                elapsedMs: res.elapsedMs || (Date.now() - startedAt),
                rowCount: res.columns.length > 0 ? res.rows.length : (res.rowsAffected ?? null),
                status: "ok",
              }, historyWarning);
              return res;
            } catch (err) {
              if (history === "all" && usePreferences.getState().history === "all") void recordQueryHistory({
                sql,
                connId: tab.connId,
                connName: tab.connName,
                database: tab.database,
                executedAt: startedAt,
                elapsedMs: Date.now() - startedAt,
                rowCount: null,
                status: "error",
                error: String(err),
              }, historyWarning);
              throw err;
            }
          },
          isCurrent,
          canContinue: () => get().meta[tab.connId] === connection,
          started: index => set(s => ({
            tabs: s.tabs.map(t => t.id === tabId && t.kind === "query" && t.runProgress
              ? { ...t, runProgress: { ...t.runProgress, currentIndex: index } } : t)
          })),
          settled: (index, executions) => set(s => ({
            tabs: s.tabs.map(t => {
              if (t.id !== tabId || t.kind !== "query") return t;
              const selected = t.followExecution === false ? t.activeExecutionIndex : index;
              return { ...t, executions, activeExecutionIndex: selected, result: executions[selected]?.result, error: executions[selected]?.error };
            })
          })),
        });
      } finally {
        if (refreshMetadata && get().meta[tab.connId] === connection && get().autocommit[tab.connId] !== false) {
          void get().refreshNode(connKey(tab.connId), { silent: true, deep: true });
        }
        if (isCurrent()) set(s => ({
          tabs: s.tabs.map(t => {
            if (t.id !== tabId || t.kind !== "query") return t;
            const connectionChanged = s.meta[tab.connId] !== connection;
            const aborted = translate(s.language, "query.connectionChanged");
            const executions = connectionChanged
              ? t.executions.map((execution, i) => i === t.runProgress?.currentIndex && !execution.result && !execution.error
                ? { ...execution, error: aborted } : execution)
              : t.executions;
            return {
              ...t, executions, running: false,
              error: executions[t.activeExecutionIndex]?.error,
              view: t.view === "explain" ? "grid" : t.view,
              runProgress: t.runProgress ? { ...t.runProgress, finishedAt: Date.now() } : undefined,
            };
          })
        }));
        if (runs.get(tabId) === owner) runs.delete(tabId);
      }
    },
    async explainTab(tabId) {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== "query" || tab.running || tab.explaining || tab.savingEdits) return;
      if (get().dirtyTabs[tabId]) {
        get().showToast({ kind: "warn", text: translate(get().language, "query.saveEditsBeforeSwitch") });
        return;
      }
      const meta = get().meta[tab.connId];
      if (!meta) {
        get().showToast({ kind: "error", text: translate(get().language, "query.notConnected") });
        return;
      }
      const resolved = resolveExplainTargetSql(tab.sql, tab.selectedSql, meta.kind);
      if (!resolved.ok) {
        get().showToast({ kind: "warn", text: resolved.reason });
        return;
      }
      if (get().resultCollapsed) {
        get().setResultCollapsed(false);
      }
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId && t.kind === "query"
            ? { ...t, explaining: true, explainPlan: undefined, explainError: undefined, view: "explain" }
            : t,
        ),
      }));
      const { statements, cleanupSql } = buildExplainSql(resolved.sql, meta.kind);
      const owner = {};
      runs.set(tabId, owner);
      const isCurrent = () => runs.get(tabId) === owner && get().tabs.some(t => t.id === tabId && t.kind === "query" && t.explaining);
      let attempted = false;
      try {
        let finalResult: QueryResult | undefined;
        for (const stmt of statements) {
          if (!isCurrent() || get().meta[tab.connId] !== meta) return;
          attempted = true;
          finalResult = await api.runQuery(tab.connId, tab.database, stmt, 2_000);
        }
        if (!isCurrent() || get().meta[tab.connId] !== meta) return;
        if (!finalResult) throw new Error("未获取到执行计划结果");
        const parsed = parseExplainPlan(resolved.sql, finalResult, meta.kind, tab.database);
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "query"
              ? { ...t, explainPlan: parsed, explainError: undefined }
              : t,
          ),
        }));
      } catch (err) {
        if (isCurrent() && get().meta[tab.connId] === meta) set((s) => ({
          tabs: s.tabs.map(t => t.id === tabId && t.kind === "query" ? { ...t, explainError: String(err) } : t),
        }));
      } finally {
        if (attempted && cleanupSql && get().meta[tab.connId] === meta) {
          await api.runQuery(tab.connId, tab.database, cleanupSql, 1).catch(() => {});
        }
        if (isCurrent()) set(s => ({
          tabs: s.tabs.map(t => t.id === tabId && t.kind === "query"
            ? s.meta[tab.connId] === meta ? { ...t, explaining: false }
              : { ...t, explaining: false, explainPlan: undefined, explainError: translate(s.language, "query.connectionChanged") }
            : t),
        }));
        if (runs.get(tabId) === owner) runs.delete(tabId);
      }
    },
    async stopTab(tabId) {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab || tab.kind !== "query" || !tab.running) return;
      const statement = activeStatement.get(tabId);
      activeStatement.delete(tabId);
      // 先放弃这次运行:迟到的结果不再写回,后面的语句也不再执行
      runs.delete(tabId);
      set((s) => ({
        tabs: s.tabs.map((t) => {
          if (t.id !== tabId || t.kind !== "query") return t;
          const index = t.runProgress?.currentIndex ?? t.activeExecutionIndex;
          const stoppedLabel = translate(s.language, "query.stopped");
          const executions = t.executions.map((e, i) => i === index && !e.result && !e.error ? { ...e, error: stoppedLabel } : e);
          const selected = t.followExecution === false ? t.activeExecutionIndex : index;
          return { ...t, running: false, executions, activeExecutionIndex: selected, result: executions[selected]?.result, error: executions[selected]?.error,
            runProgress: t.runProgress ? { ...t.runProgress, finishedAt: Date.now() } : undefined };
        }),
      }));
      const stopped = get().tabs.find(t => t.id === tabId);
      if (!statement || get().meta[tab.connId] !== tab.resultConnection) {
        get().showToast({ kind: "warn", text: translate(get().language, "query.cancelledLocalOnly") });
        return;
      }
      // A cancellation response can arrive after the user has started another script.
      const stillStopped = () => {
        const current = get().tabs.find(t => t.id === tabId);
        return current?.kind === "query" && stopped?.kind === "query" && current.runProgress === stopped.runProgress;
      };
      try {
        const cancelled = await api.cancelQuery(statement.connId, statement.database, statement.runId);
        if (!stillStopped()) return;
        get().showToast(cancelled
          ? { kind: "success", text: translate(get().language, "query.cancelledServer") }
          : { kind: "warn", text: translate(get().language, "query.cancelledLocalOnly") });
      } catch (error) {
        if (stillStopped()) get().showToast({ kind: "warn", text: translate(get().language, "query.cancelFailed", { error: String(error) }) });
      }
    },
    selectExecution(tabId, index) {
      const current = get().tabs.find(tab => tab.id === tabId);
      if (current?.kind === "query" && current.activeExecutionIndex !== index && (get().dirtyTabs[tabId] || current.savingEdits)) {
        get().showToast({ kind: "warn", text: translate(get().language, "query.saveEditsBeforeSwitch") });
        return;
      }
      set((s) => ({
        tabs: s.tabs.map((tab) => {
          if (tab.id !== tabId || tab.kind !== "query")
            return tab;
          const execution = tab.executions[index];
          if (!execution)
            return tab;
          return {
            ...tab,
            activeExecutionIndex: index,
            followExecution: false,
            result: execution.result,
            error: execution.error,
          };
        }),
      }));
    },
    async saveResultEdits(tabId, edits) {
      const tab = get().tabs.find((item) => item.id === tabId);
      const result = tab?.kind === "query" ? tab.result : undefined;
      const context = tab?.kind === "query" ? tab.tableContext : undefined;
      if (edits.length === 0) return;
      if (!tab || tab.kind !== "query" || !result || !context) throw new Error("原查询结果已不可用，未保存修改");
      if (tab.running || tab.explaining || tab.savingEdits) throw new Error("当前结果正在执行或保存，请等待完成");
      if (tab.rolledBack) throw new Error(translate(get().language, "tx.reviewRollback"));
      if (!tab.resultConnection || get().meta[tab.connId] !== tab.resultConnection || tab.database !== context.database) {
        throw new Error(translate(get().language, "query.connectionChanged"));
      }
      const executionIndex = tab.activeExecutionIndex;
      const originalExecution = tab.executions[executionIndex];
      if (!matchesPreviewExecution(originalExecution?.sql, context.previewSql, get().meta[tab.connId]?.kind))
        throw new Error("当前结果不属于可编辑的表预览");
      set(s => ({ tabs: s.tabs.map(t => t.id === tabId && t.kind === "query" ? { ...t, savingEdits: true } : t) }));
      try {
        if (!context.editable || tab.sql.trim() !== context.previewSql.trim()) {
          throw new Error("当前查询不再匹配可编辑的表预览");
        }
        const connection = get().meta[tab.connId];
        const kind = connection.kind;
        const keyless = !context.columns.some(column => column.isPrimaryKey);
        const engine = keyless && (kind === "mysql" || kind === "mariadb")
          ? (await api.listTables(tab.connId, context.database, context.schema, context.table))
            .find(table => table.name === context.table)?.engine : undefined;
        if (get().meta[tab.connId] !== connection) throw new Error(translate(get().language, "query.connectionChanged"));
        const plan = planTableWrite({
          ...context, connId: tab.connId, kind,
          transactional: supportsAtomicWrites(kind, connection.manualTransactions, engine),
        }, context.columns, result, "", { edits, columns: [], inserts: [], deletes: [] },
        key => translate(get().language, key));
        if (plan.bound.length) await api.applyCellEdits(plan.bound);
        else await api.runStatements(tab.connId, context.database, plan.statements, plan.expect);
        const byRow = new Map<number, EditDraft[]>();
        for (const edit of edits) {
          const group = byRow.get(edit.row) ?? [];
          group.push(edit);
          byRow.set(edit.row, group);
        }
        const nextRows = result.rows.map((row, r) => {
          const rowEdits = byRow.get(r);
          if (!rowEdits)
            return row;
          const copy = [...row];
          for (const edit of rowEdits)
            copy[edit.column] = edit.newValue;
          return copy;
        });
        const nextResult: QueryResult = { ...result, rows: nextRows };
        set(s => ({
          tabs: s.tabs.map(t => {
            if (t.id !== tabId || t.kind !== "query" || t.executions[executionIndex] !== originalExecution) return t;
            return {
              ...t,
              result: t.result === result ? nextResult : t.result,
              executions: t.executions.map((execution, index) => index === executionIndex ? { ...execution, result: nextResult } : execution),
            };
          }),
        }));
        get().showToast({
          kind: "success",
          text: get().autocommit[tab.connId] === false ? translate(get().language, "edit.manualPending")
            : translate(get().language, "edit.savedChanges", { count: edits.length }),
        });
      }
      catch (error) {
        get().showToast({ kind: "error", text: String(error) });
        throw error;
      }
      finally {
        set(s => ({ tabs: s.tabs.map(t => t.id === tabId && t.kind === "query" && t.savingEdits ? { ...t, savingEdits: false } : t) }));
      }
    },
    async createDemo() {
      try {
        const cfg = await api.createDemo();
        await get().refreshConnections();
        await get().connect(cfg.id);
        const tabId = get().openQueryTab({
          connId: cfg.id,
          database: "main",
          sql: "SELECT sale_date,\n       amount AS total_amount,\n       quantity AS total_quantity\nFROM demo_sales\nORDER BY sale_date;",
          title: "demo_sales",
        });
        await get().runTab(tabId);
        get().showToast({ kind: "success", text: translate(get().language, "demo.created") });
      }
      catch (e) {
        get().showToast({ kind: "error", text: String(e) });
      }
    }
  });
};
