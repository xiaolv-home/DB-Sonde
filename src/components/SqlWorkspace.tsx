import {
  Check,
  Database,
  Gauge,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Save
} from "lucide-react";
import { lazy, Suspense, useCallback, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import AiInline from "../features/ai/AiInline";
import EditorContextMenu from "../features/ai/EditorContextMenu";
import type { InlineAction } from "../features/ai/prompt";
import { useDrag } from "../hooks/useDrag";
import { useI18n } from "../hooks/useI18n";
import { DATABASE_CAPABILITIES } from "../lib/databaseDialect";
import { catalogKey, useApp } from "../store/appStore";
import type { QueryTab } from "../store/appTypes";
import { connKey } from "../store/stateKeys";
import QueryResults from "./QueryResults";
import SqlEditor, { type EditorAiContext } from "./SqlEditor";

const QueryHistoryDialog = lazy(() => import("./QueryHistoryDialog"));

/** 工具栏上的执行 / 停止 / 保存按下时不抢编辑器的焦点:选区和光标原地不动,
 *  执行完接着点编辑器、按 ⌘↩ 都不用先「找回焦点」(WebKit 找回焦点时会滚回旧选区,见 editorClickGuard)。 */
const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();

export default function SqlWorkspace({ tab }: { tab: QueryTab; }) {
  const { t } = useI18n();
  const tabId = tab.id;
  // CodeMirror 会在 onChange 的引用变化时重新配置全部扩展。
  const updateSql = useCallback((sql: string) => useApp.getState().updateSql(tabId, sql), [tabId]);
  const resultHeight = useApp(s => { const current = s.tabs.find(t => t.id === tabId); return current?.kind === "query" ? current.resultHeight ?? s.resultHeight : s.resultHeight; });
  const resultCollapsed = useApp(s => s.resultCollapsed);
  const connKind = useApp((s) => (tab ? s.meta[tab.connId]?.kind : undefined));
  const connected = useApp((s) => (tab ? !!s.meta[tab.connId] : false));
  const resultDirty = useApp(s => !!s.dirtyTabs[tabId]);
  const autoCommit = useApp((s) => (tab ? s.autocommit[tab.connId] ?? true : true));
  const key = tab ? catalogKey(tab.connId, tab.database) : "";
  const catalog = useApp((s) => (key ? s.catalogs[key] : undefined));
  const catalogLoading = useApp((s) => (key ? !!s.catalogLoading[key] : false));
  const hasMultiDb = useApp((s) => (tab ? !!s.meta[tab.connId]?.hasMultipleDatabases : false));
  // 以后端连上时探明的为准;老版本后端没这个字段时退回按引擎类型的默认
  const manualTx = useApp((s) => (tab ? s.meta[tab.connId]?.manualTransactions : undefined));
  const connectionKey = connKey(tab.connId);
  const databases = useApp(useShallow(s => (s.nodes[connectionKey]?.childKeys ?? []).flatMap(key => {
    const db = s.nodes[key]?.database;
    return db ? [db] : [];
  })));
  const databasesLoading = useApp(s => !!s.nodes[connectionKey]?.loading);
  const language = useApp((s) => s.language);

  // 分隔条在结果区上方:往上拖(delta 为负)结果区变高
  const resizer = useDrag("y", {
    start: () => {
      const s = useApp.getState();
      const current = s.tabs.find(t => t.id === tabId);
      return current?.kind === "query" ? current.resultHeight ?? s.resultHeight : s.resultHeight;
    },
    move: (startHeight, delta) => useApp.getState().setResultHeight(startHeight - delta, tabId),
  });
  const [menuCtx, setMenuCtx] = useState<EditorAiContext | null>(null);
  const [aiCtx, setAiCtx] = useState<{ ctx: EditorAiContext; action: InlineAction | "ask"; } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  return (
    <div className="main">

      <div className="editor-wrap">
        <div className="editor-bar">
          {tab.running ? (
            /* 跑着的时候这个位置就是「停止」:MySQL / PostgreSQL 让数据库真的取消这条语句,
               其余库停止等待;脚本里剩下的语句不再执行。 */
            <button className="btn danger sm" onMouseDown={keepEditorFocus} onClick={() => void useApp.getState().stopTab(tab.id)} title="停止正在执行的 SQL">
              <Loader2 size={14} className="spin" /> 停止
            </button>
          ) : (
            <button
              className="btn primary sm"
              onMouseDown={keepEditorFocus}
              onClick={() => useApp.getState().runTab(tab.id)}
              disabled={tab.explaining || tab.savingEdits || !connected}
              title={t("query.runTitle")}
            >
              <Play size={14} />
              {tab.selectedSql?.trim() ? t("query.runSelection") : t("query.run")}
            </button>
          )}
          <button
            className="btn sm"
            title={t("query.explainTitle")}
            onMouseDown={keepEditorFocus}
            disabled={tab.running || tab.explaining || tab.savingEdits || resultDirty || !connected}
            onClick={() => void useApp.getState().explainTab(tab.id)}
          >
            {tab.explaining ? <Loader2 size={14} className="spin" /> : <Gauge size={14} />}
            {t("query.explain")}
          </button>
          <button className="btn sm" title="保存 SQL 脚本 (⌘S / Ctrl+S)" onMouseDown={keepEditorFocus} onClick={() => useApp.getState().saveTab(tab.id)}><Save size={14} />保存</button>
          <button
            className="btn sm"
            title={t("query.historyTitle")}
            onMouseDown={keepEditorFocus}
            onClick={() => setHistoryOpen(true)}
          >
            <History size={14} /> {t("query.history")}
          </button>
          <span className="conn-pill">
            <span className="dot" style={{ background: connected ? "var(--green)" : "var(--text-3)" }} />
            <span className="conn-pill-name" title={tab.connName}>{tab.connName}</span>
          </span>
          {connected && hasMultiDb && (
            <span className="editor-database">
              <Database size={13} />
              <select
                className="db-picker"
                value={tab.database ?? ""}
                disabled={!autoCommit || tab.running || tab.explaining || tab.savingEdits || resultDirty}
                onChange={(e) => useApp.getState().setTabDatabase(tab.id, e.target.value)}
                title={language === "en" ? "Active database" : "当前数据库"}
              >
                <option value="" disabled>{language === "en" ? "Select database…" : "选择数据库…"}</option>
                {tab.database && !databases.includes(tab.database) && <option value={tab.database}>{tab.database}</option>}
                {databases.map((db) => (
                  <option key={db} value={db}>
                    {db}
                  </option>
                ))}
              </select>
              <button
                className="icon-btn"
                title={t("query.refreshDatabases")}
                aria-label={t("query.refreshDatabases")}
                disabled={databasesLoading}
                onMouseDown={keepEditorFocus}
                onClick={() => void useApp.getState().refreshNode(connectionKey)}
              >
                <RefreshCw size={13} className={databasesLoading ? "spin" : undefined} />
              </button>
            </span>
          )}
          {!connected && (
            <button className="btn sm" onClick={() => void useApp.getState().connect(tab.connId).catch(() => { })}>{t("query.disconnected")} · 连接</button>
          )}
          {connected && catalogLoading && (
            <span className="catalog-status"><Loader2 size={12} className="spin" /> {t("query.loadingMetadata")}</span>
          )}
          <div className="toolbar-spacer" />
          {connected && connKind && (manualTx ?? DATABASE_CAPABILITIES[connKind].manualTransactions) && (
            <div className="ac-controls">
              {!autoCommit && (
                <>
                  <button
                    className="btn sm"
                    title={t("tx.commit")}
                    onClick={() => useApp.getState().commitSession(tab.connId)}
                  >
                    <Check size={13} /> {t("tx.commit")}
                  </button>
                  <button
                    className="btn sm"
                    title={t("tx.rollback")}
                    onClick={() => useApp.getState().rollbackSession(tab.connId)}
                  >
                    <RotateCcw size={13} /> {t("tx.rollback")}
                  </button>
                </>
              )}
              <label className={`ac-toggle ${autoCommit ? "on" : "off"}`}>
                <input
                  type="checkbox"
                  checked={autoCommit}
                  onChange={(e) => useApp.getState().setAutocommit(tab.connId, e.target.checked, tab.database)}
                />
                <span>{autoCommit ? t("autocommit.label") : t("autocommit.manual")}</span>
              </label>
            </div>
          )}
        </div>

        <SqlEditor
          value={tab.sql}
          kind={connKind}
          catalog={catalog}
          onChange={updateSql}
          onSelectionChange={(sql) => useApp.getState().updateSelection(tab.id, sql)}
          onRun={() => useApp.getState().runTab(tab.id)}
          onAiInvoke={setMenuCtx}
        />
      </div>

      {menuCtx && (
        <EditorContextMenu
          ctx={menuCtx}
          onRunSelection={() => useApp.getState().runTab(tab.id)}
          onExplain={() => void useApp.getState().explainTab(tab.id)}
          onAiAction={(action) => setAiCtx({ ctx: menuCtx, action })}
          onClose={() => setMenuCtx(null)}
        />
      )}

      {historyOpen && (
        <Suspense fallback={null}>
          <QueryHistoryDialog
            currentConnId={tab.connId}
            currentTabId={tab.id}
            onClose={() => setHistoryOpen(false)}
          />
        </Suspense>
      )}

      {aiCtx && (
        <AiInline
          ctx={aiCtx.ctx}
          action={aiCtx.action}
          kind={connKind}
          catalog={catalog}
          onRunSql={(sql) => {
            const id = useApp.getState().openQueryTab({ connId: tab.connId, database: tab.database, sql, readOnly: true, title: "AI · 只读查询" });
            useApp.getState().runTab(id);
          }}
          onClose={() => setAiCtx(null)}
        />
      )}

      <div
        className={`resizer-y sql-result-resizer ${resizer.active ? "active" : ""}`}
        onPointerDown={resizer.onPointerDown}
        onDoubleClick={() => useApp.getState().setResultCollapsed(!resultCollapsed)}
        title="拖动调整结果区高度,双击收起/展开"
      />

      <QueryResults tab={tab} height={resultHeight} collapsed={resultCollapsed} />
    </div>
  );
}
