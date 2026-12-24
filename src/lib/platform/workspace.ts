import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../mockBackend";

export const workspaceApi = {
  /** 链路画布单独开一个系统窗口(已开着就拉到前面,并通知切到指定画布) */
  openCanvasWindow: (focusId?: string) => invoke<void>("open_canvas_window", { focusId: focusId ?? null }),
  saveHtmlCopy: (title: string, content: string) =>
    inTauri ? invoke<string>("workspace_save_html", { title, content }) : Promise.resolve(undefined),
  loadCanvases: () => inTauri ? invoke<unknown>("load_canvases") : Promise.resolve(null),
  saveCanvases: (documents: unknown) => inTauri ? invoke<void>("save_canvases", { documents }) : Promise.resolve(),
  loadCanvasHistory: () => inTauri ? invoke<unknown>("load_canvas_history") : Promise.resolve(null),
  saveCanvasHistory: (history: unknown) => inTauri ? invoke<void>("save_canvas_history", { history }) : Promise.resolve(),
  takeLegacyStorageNotice: () => inTauri ? invoke<boolean>("take_legacy_storage_notice") : Promise.resolve(false),
  loadQueryHistory: () => inTauri ? invoke<unknown>("load_query_history") : Promise.resolve(null),
  saveQueryHistory: (entries: unknown) => inTauri ? invoke<void>("save_query_history", { entries }) : Promise.resolve(),

  finishWorkspaceExit: () => invoke<void>("finish_workspace_exit"),
  enableWorkspaceExitGuard: () => invoke<void>("enable_workspace_exit_guard"),
};
