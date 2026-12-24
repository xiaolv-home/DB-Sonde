import { flushScriptWrites } from "../lib/scriptWrites";
import { translate } from "../i18n";
import { api } from "../lib/api";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { inTauri } from "../lib/mockBackend";
import { useI18n } from "../hooks/useI18n";
import { hasRunningTask, isUnsavedTab, needsExitReview } from "../lib/workspaceSession";
import { useApp } from "../store/appStore";
import { flushQueryHistory } from "../lib/queryHistory";
import { persistWorkspace } from "../store/workspacePersistence";

export default function WorkspaceLifecycle() {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const leaving = useRef(false);
  // 退出前仍直接读取最新状态。仅在弹窗打开时订阅并整理待确认事项。
  const state = useApp(s => confirming ? s : null);
  const finish = async (skipSave = false) => {
    if (leaving.current) return;
    leaving.current = true; setBusy(true); setError("");
    try {
      if (!skipSave) {
        await flushScriptWrites();
        persistWorkspace(useApp.getState());
        await flushQueryHistory();
        if (inTauri) {
          const { flushCanvasWindow } = await import("../lib/platform/canvasWindowSync");
          await flushCanvasWindow();
        }
      }
      if (inTauri) await api.finishWorkspaceExit();
      else { leaving.current = false; setBusy(false); setConfirming(false); }
    } catch (reason) {
      leaving.current = false; setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)); setConfirming(true);
    }
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      try { persistWorkspace(useApp.getState()); return true; }
      catch { return false; /* Persistent storage notice remains visible; exit is guarded too. */ }
    };
    const unsubscribe = useApp.subscribe((next, previous) => {
      if (next.tabs === previous.tabs && next.activeTabId === previous.activeTabId && next.savedQueries === previous.savedQueries && next.dirtyTabs === previous.dirtyTabs) return;
      clearTimeout(timer); timer = setTimeout(persist, 150);
    });
    const requestExit = () => {
      const current = useApp.getState();
      if (needsExitReview(current)) setConfirming(true);
      else void finish();
    };
    if (inTauri) void listen("workspace-exit-requested", requestExit).then(async off => {
      if (disposed) { off(); return; }
      unlisten = off;
      await api.enableWorkspaceExitGuard();
    }).catch(reason => useApp.getState().showToast({ kind: "error", text: translate(useApp.getState().language, "exit.guardError", { reason: String(reason) }) }));
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      const saved = persist();
      const current = useApp.getState();
      if (!saved || needsExitReview(current)) { event.preventDefault(); event.returnValue = ""; }
    };
    // Desktop close/Cmd+Q is handled by Rust so the window remains available.
    if (!inTauri) window.addEventListener("beforeunload", beforeUnload);
    return () => { disposed = true; clearTimeout(timer); unsubscribe(); unlisten?.(); window.removeEventListener("beforeunload", beforeUnload); };
  }, []);
  if (!state) return null;
  const unsaved = state.tabs.filter(tab => isUnsavedTab(tab, state));
  const running = state.tabs.filter(hasRunningTask);
  return <div className="modal-backdrop">
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="workspace-exit-title" style={{ width: 480 }}>
      <div className="modal-head"><h3 id="workspace-exit-title">{t("exit.title")}</h3></div>
      <div className="modal-body">
        {unsaved.length > 0 && <><p>{t("exit.pending")}</p><ul style={{ maxHeight: 220, overflowY: "auto" }}>{unsaved.map(tab => <li key={tab.id}>{tab.title}</li>)}</ul><p>{t("exit.discard")}</p></>}
        {running.length > 0 && <p>{t("exit.running", { count: running.length })}</p>}
        {Object.values(state.autocommit).includes(false) && <p>{t("exit.manual")}</p>}
        {error && <p role="alert" style={{ color: "var(--red)" }}>{error} {t("exit.skipWarning")}</p>}
      </div>
      <div className="modal-foot">
        <button className="btn" autoFocus disabled={busy} onClick={() => setConfirming(false)}>{t("exit.back")}</button>
        {error && <button className="btn danger" disabled={busy} onClick={() => void finish(true)}>{t("exit.skip")}</button>}
        <button className="btn danger" disabled={busy} onClick={() => void finish()}>{error ? t("exit.retry") : t("exit.confirm")}</button>
      </div>
    </div>
  </div>;
}
