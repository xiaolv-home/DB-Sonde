/* 独立的链路画布窗口:能和主窗口的数据库并排看(桌面版由 src-tauri/src/canvas_window.rs 打开)。
 * 明暗主题跟着主窗口:主窗口一切,这边通过 storage 事件立刻跟上。 */
import { useEffect, useRef } from "react";
import { bindCanvasWindow, type CanvasWindowActions } from "../../lib/platform/canvasWindowSync";
import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react";
import { useApp } from "../../store/appStore";
import { applySyntaxTheme, isSyntaxTheme } from "../../store/syntaxThemes";
import { applyTheme, isTheme } from "../../store/themes";
import { installAppEditKeys } from "../../components/editorKit";
import CanvasOverlay from "./CanvasOverlay";

function Toast() {
  const toast = useApp((s) => s.toast);
  if (!toast) return null;
  const Icon = toast.kind === "error" ? CircleX : toast.kind === "success" ? CircleCheck : toast.kind === "warn" ? TriangleAlert : Info;
  return <div className={`toast ${toast.kind}`}><Icon size={15} /><span>{toast.text}</span></div>;
}

export default function CanvasWindow() {
  const actions = useRef<CanvasWindowActions>(null);
  const binding = useRef<Promise<() => Promise<void>> | null>(null);
  const bind = () => {
    binding.current = bindCanvasWindow(() => actions.current);
    void binding.current.catch(error => useApp.getState().showToast({ kind: "error", text: String(error) }));
    return binding.current;
  };
  const closeWindow = async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    // Remove our close interceptor before issuing the already-approved close.
    const off = await binding.current?.catch(() => null);
    await off?.();
    try { await getCurrentWindow().close(); }
    catch (error) { bind(); throw error; }
  };
  useEffect(() => {
    bind();
    return () => { void binding.current?.then(off => off()).catch(() => {}); };
  }, []);
  useEffect(() => {
    installAppEditKeys();
    applyTheme(useApp.getState().theme);
    applySyntaxTheme(useApp.getState().syntaxTheme);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "theme" && isTheme(e.newValue)) applyTheme(e.newValue);
      if (e.key === "syntaxTheme" && e.newValue && isSyntaxTheme(e.newValue)) applySyntaxTheme(e.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return (
    <>
      <CanvasOverlay onClose={closeWindow} windowActions={actions} standalone />
      <Toast />
    </>
  );
}
