import StartPage from "./StartPage";
import { Loader2, PlugZap } from "lucide-react";
import { lazy, memo, Suspense, useEffect, useState } from "react";
import { useI18n } from "../hooks/useI18n";
import { useApp, type WorkspaceTab } from "../store/appStore";
import GridWindowEnabled, { GridTabVisible } from "./GridWindowContext";
import DatabaseBrowser from "./DatabaseBrowser";
import PanelErrorBoundary from "./PanelErrorBoundary";
import PythonPanel from "./PythonPanel";
import SqlWorkspace from "./SqlWorkspace";
import TableInspector from "./TableInspector";
import WorkspaceTabBar from "./WorkspaceTabBar";
import WorkspaceOpening from "./WorkspaceOpening";

const RoutineWorkspace = lazy(() => import("./RoutineWorkspace"));
const DashboardWorkspace = lazy(() => import("../features/dashboard/DashboardWorkspace"));
const AnalysisWorkspace = lazy(() => import("../features/agent/AnalysisWorkspace"));


export default function QueryPanel() {
  const tabs = useApp(s => s.tabs);
  const activeTabId = useApp(s => s.activeTabId);
  const connectionsReady = useApp(s => s.connectionsReady);
  useEffect(() => {
    if (!connectionsReady || !activeTabId) return;
    const state = useApp.getState();
    const tab = state.tabs.find(item => item.id === activeTabId);
    if (!tab?.connId || !["query", "table", "database", "routine"].includes(tab.kind) || state.meta[tab.connId]) return;
    // The backend reuses encrypted credentials, or returns CREDENTIAL_REQUIRED before connecting.
    // Only the active tab restores; SQL editors never execute their saved statements.
    void state.connect(tab.connId, null, "restore");
  }, [activeTabId, connectionsReady]);
  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      const current = useApp.getState();
      const tab = current.tabs.find(t => t.id === current.activeTabId);
      if (tab?.kind !== "query") return;
      event.preventDefault(); current.saveTab(tab.id);
    };
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  }, []);
  return <div className="main"><WorkspaceTabBar />
    {tabs.length === 0 && <StartPage />}
    <OpenPanes tabs={tabs} activeTabId={activeTabId} />
  </div>;
}

// 保留最近使用的三个网格。其他页仅卸载行列节点,不销毁工作区、编辑器或待提交修改。
const GRID_CACHE_SIZE = 3;
function OpenPanes({ tabs, activeTabId }: { tabs: WorkspaceTab[]; activeTabId?: string }) {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    const open = new Set(useApp.getState().tabs.map(tab => tab.id));
    setRecent(previous => {
      const next = previous.filter(id => open.has(id) && id !== activeTabId);
      if (activeTabId && open.has(activeTabId)) next.unshift(activeTabId);
      return next.length === previous.length && next.every((id, i) => id === previous[i]) ? previous : next;
    });
  }, [activeTabId, tabs.length]);
  const visited = new Set(recent);
  const warm = new Set(recent.filter(id => id !== activeTabId).slice(0, GRID_CACHE_SIZE - 1));
  return tabs.map(tab => {
    const active = tab.id === activeTabId;
    if (!active && !visited.has(tab.id)) return null;
    return <WorkspacePane key={tab.id} tab={tab} active={active} keepGrid={active || warm.has(tab.id)} />;
  });
}

const WorkspacePane = memo(function WorkspacePane({ tab, active, keepGrid }: {
  tab: WorkspaceTab; active: boolean; keepGrid: boolean;
}) {
  // 仅具有后台轮询或暂停逻辑的页面需要接收激活事件。
  const needsActivity = tab.kind === "database" || tab.kind === "dashboard";
  return <div className="workspace-pane" style={{ display: active ? "flex" : "none" }}>
    <PanelErrorBoundary name={tab.title}>
      <GridWindowEnabled.Provider value={keepGrid}>
        <GridTabVisible.Provider value={active}>
          <WorkspaceContent tab={tab} active={needsActivity && active} />
        </GridTabVisible.Provider>
      </GridWindowEnabled.Provider>
    </PanelErrorBoundary>
  </div>;
});

/* Missing credentials only affect this pane; the global navigation stays usable. */
function DisconnectedState({ tab }: { tab: { connId: string; connName: string; title: string; database?: string } }) {
  const { t } = useI18n();
  const connecting = useApp((s) => !!s.connecting[tab.connId]);
  const notice = useApp(s => s.restoreNotice[tab.connId] ?? s.connectionsError);
  const ready = useApp(s => s.connectionsReady);
  const where = [tab.connName, tab.database].filter(Boolean).join(" · ");
  return (
    <div className="disconnected">
      <div className="disconnected-card">
        <span className="disconnected-icon"><PlugZap size={22} /></span>
        <h3>{tab.title}</h3>
        <p className="disconnected-where">{where}</p>
        <p className="disconnected-why">{notice ?? t("workspace.connecting")}</p>
        <button
          className="btn primary"
          disabled={connecting}
          onClick={() => void (ready ? useApp.getState().connect(tab.connId) : useApp.getState().init()).catch(() => { /* 失败由 connect 自己 toast */ })}
        >
          {connecting ? <><Loader2 size={14} className="spin" /> {t("workspace.connecting")}</> : t("workspace.connectAndOpen")}
        </button>
      </div>
    </div>
  );
}

const WorkspaceContent = memo(function WorkspaceContent({ tab, active }: { tab: WorkspaceTab; active: boolean }) {
  const { t } = useI18n();
  const connected = useApp(s => !!s.meta[tab.connId]);
  const notice = useApp(s => s.restoreNotice[tab.connId] ?? s.connectionsError);
  if (tab.kind === "database" || tab.kind === "table" || tab.kind === "routine") {
    return <WorkspaceOpening connected={connected} notice={notice} label={[tab.connName, tab.database].filter(Boolean).join(" · ")}>
      {!connected ? <DisconnectedState tab={tab} />
        : tab.kind === "table" ? <TableInspector tab={tab} />
        : tab.kind === "database" ? <DatabaseBrowser tab={tab} active={active} />
        : <Suspense fallback={null}><RoutineWorkspace tab={tab} /></Suspense>}
    </WorkspaceOpening>;
  }

  if (tab.kind === "python") {
    return <div className="main"><PythonPanel tab={tab} /></div>;
  }

  if (tab.kind === "analysis") {
    return (
      <div className="main">
        <Suspense fallback={<div className="object-state"><Loader2 size={18} className="spin" />载入中…</div>}>
          <AnalysisWorkspace tab={tab} />
        </Suspense>
      </div>
    );
  }

  if (tab.kind === "dashboard") {
    return (
      <div className="main">
        <Suspense fallback={<div className="object-state"><Loader2 size={18} className="spin" />{t("dashboard.loading")}</div>}>
          <DashboardWorkspace tab={tab} active={active} />
        </Suspense>
      </div>
    );
  }

  return <SqlWorkspace tab={tab} />;
});
