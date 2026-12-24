import SettingsButton from "./features/settings/SettingsButton";
import { Boxes, CircleCheck, CircleX, Database, Info, LayoutDashboard, LineChart, Plus, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useRef } from "react";
import { useRetainedContent } from "./hooks/useRetainedContent";
import ConnectionDialog from "./components/ConnectionDialog";
import PanelErrorBoundary from "./components/PanelErrorBoundary";
import PasswordDialog from "./components/PasswordDialog";
import QueryPanel from "./components/QueryPanel";
import Sidebar from "./components/Sidebar";
import { SyntaxThemePicker, ThemePicker } from "./components/ThemePickers";
import StorageNotice from "./components/StorageNotice";
import WorkspaceLifecycle from "./components/WorkspaceLifecycle";
import TabCloseConfirm from "./components/TabCloseConfirm";
import { useAi } from "./features/ai/aiStore";
import { openAsset } from "./features/assets/AssetShell";
import { AiFeature, AssetFeatures, EntityFeature } from "./features/FeatureHosts";
import { useDrag } from "./hooks/useDrag";
import { useI18n } from "./hooks/useI18n";
import { api } from "./lib/api";
import { useApp } from "./store/appStore";
import { kindLabel } from "./types";

function Toolbar() {
  const { language, t } = useI18n();
  const panelOpen = useAi(s => s.panelOpen);
  const activeKind = useApp(s => s.tabs.find(tab => tab.id === s.activeTabId)?.kind);
  return (
    <header className="toolbar">
      <div className="brand">
        <img className="brand-icon" src="/db-sonde.png" alt="" />
        <span>DB Sonde</span>
      </div>
      <nav className="toolbar-workspaces" aria-label={t("toolbar.workspaces")}>
        <button className="btn toolbar-tool" aria-expanded={panelOpen} onClick={() => useAi.getState().togglePanel()} title="AI" aria-label="AI">
          <Sparkles size={15} /> <span>AI</span>
        </button>
        <button className="btn toolbar-tool" aria-current={activeKind === "analysis" ? "page" : undefined} onClick={() => useApp.getState().openAnalysisTab()} title={t("toolbar.analysis")} aria-label={t("toolbar.analysis")}>
          <LineChart size={15} /> <span>{t("toolbar.analysis")}</span>
        </button>
        <button className="btn toolbar-tool" aria-current={activeKind === "dashboard" ? "page" : undefined} onClick={() => useApp.getState().openDashboardTab()} title={t("toolbar.dashboard")} aria-label={t("toolbar.dashboard")}>
          <LayoutDashboard size={15} /> <span>{t("toolbar.dashboard")}</span>
        </button>
        <button className="btn toolbar-tool" onClick={() => openAsset("datasets")} title={t("toolbar.assets")} aria-label={t("toolbar.assets")}>
          <Boxes size={15} /> <span>{t("toolbar.assets")}</span>
        </button>
      </nav>
      <div className="toolbar-spacer" />
      <button className="btn toolbar-new" title={t("toolbar.newConnection")} aria-label={t("toolbar.newConnection")} onClick={() => useApp.getState().openDialog()}>
        <Plus size={15} /> <span>{t("toolbar.newConnection")}</span>
      </button>
      <div className="toolbar-preferences">
        <button
          className="btn language-btn"
          title={t("language.switch")}
          onClick={() => useApp.getState().setLanguage(language === "zh-CN" ? "en" : "zh-CN")}
        >
          {language === "zh-CN" ? "EN" : "中文"}
        </button>
        <SyntaxThemePicker />
        <ThemePicker />
        <SettingsButton />
      </div>
    </header>
  );
}

function StatusBar() {
  const { t } = useI18n();
  const activeTab = useApp((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const meta = useApp((s) => (activeTab ? s.meta[activeTab.connId] : undefined));
  const connectedCount = useApp((s) => Object.keys(s.meta).length);

  return (
    <div className="statusbar">
      <span className="sb-item">
        <Database size={13} />
        {connectedCount > 0
          ? t("status.connected", { count: connectedCount })
          : t("status.noConnection")}
      </span>
      {meta && (
        <>
          <span className="sb-item">{kindLabel(meta.kind)}</span>
          {meta.currentDatabase && <span className="sb-item">{meta.currentDatabase}</span>}
          {meta.serverVersion && (
            <span className="sb-item" style={{ color: "var(--text-3)" }}>
              {meta.serverVersion}
            </span>
          )}
        </>
      )}
      <span className="sb-spacer" />
      {activeTab?.kind === "query" && activeTab.result && activeTab.result.columns.length > 0 && (
        <span className="sb-item">
          {t("status.rowsElapsed", {
            rows: activeTab.result.rows.length.toLocaleString(),
            ms: activeTab.result.elapsedMs,
          })}
        </span>
      )}
    </div>
  );
}

function Toast() {
  const current = useApp((s) => s.toast);
  const ref = useRef<HTMLDivElement>(null);
  const toast = useRetainedContent(current ?? null, ref);
  if (!toast) return null;
  const Icon = toast.kind === "error" ? CircleX : toast.kind === "success" ? CircleCheck : toast.kind === "warn" ? TriangleAlert : Info;
  return (
    <div ref={ref} inert={!current} className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
      <Icon size={15} />
      <span>{toast.text}</span>
    </div>
  );
}

export default function App() {
  const sidebarWidth = useApp((s) => s.sidebarWidth);
  const dialogOpen = useApp((s) => s.dialogOpen);
  const passwordPromptId = useApp((s) => s.passwordPromptId);

  useEffect(() => {
    void useApp.getState().init().then(async () => {
      if (!await api.takeLegacyStorageNotice().catch(() => false)) return;
      const { language, showToast } = useApp.getState();
      showToast({
        kind: "info",
        text: language === "zh-CN"
          ? "旧密码、AI 设置和历史仍加密保留。连接时请重新输入数据库密码，AI 设置需重新填写。"
          : "Previous passwords, AI settings and history remain encrypted. Re-enter passwords when connecting and configure AI again.",
      });
    });
    void import("./features/metrics/importCatalog")
      .then(module => module.loadConfiguredCatalog())
      .catch(error => useApp.getState().showToast({ kind: "error", text: `指标目录导入失败：${String(error)}` }));
  }, []);

  const resizer = useDrag("x", {
    start: () => useApp.getState().sidebarWidth,
    move: (startWidth, delta) => useApp.getState().setSidebarWidth(startWidth + delta),
  });

  return (
    <div className="app">
      <Toolbar />
      <div className="body">
        <div style={{ width: sidebarWidth, flex: `0 0 ${sidebarWidth}px`, display: "flex", minHeight: 0 }}>
          <PanelErrorBoundary name="数据库导航"><Sidebar /></PanelErrorBoundary>
        </div>
        <div className={`resizer-x ${resizer.active ? "active" : ""}`} onPointerDown={resizer.onPointerDown} />
        <QueryPanel />
        <AiFeature />
      </div>
      <StorageNotice />
      <StatusBar />
      {dialogOpen && <ConnectionDialog />}
      {passwordPromptId && (
        <PasswordDialog key={passwordPromptId} connectionId={passwordPromptId} />
      )}
      <AssetFeatures />
      <EntityFeature />
      <WorkspaceLifecycle />
      <TabCloseConfirm />
      <Toast />
    </div>
  );
}
