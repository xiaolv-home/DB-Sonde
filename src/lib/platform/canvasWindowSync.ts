import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, Window } from "@tauri-apps/api/window";

const requestSave = "canvas://flush";
const saveResult = "canvas://flushed";
const label = "lineage-canvas";
interface Result { id: string; saved: boolean }

/** The main window must not exit while the independent canvas still has a pending edit. */
export async function flushCanvasWindow() {
  if (!await Window.getByLabel(label)) return;
  const id = crypto.randomUUID();
  let reply!: (saved: boolean) => void;
  const result = new Promise<boolean>(resolve => { reply = resolve; });
  const stop = await listen<Result>(saveResult, event => {
    if (event.payload.id === id) reply(event.payload.saved);
  });
  const timer = setTimeout(() => reply(false), 6000);
  try {
    await emit(requestSave, id);
    if (!await result && await Window.getByLabel(label)) {
      throw new Error("未确认链路画布已保存。请检查画布窗口，不保存直接退出可能丢失修改。");
    }
  } finally {
    clearTimeout(timer);
    stop();
  }
}

export interface CanvasWindowActions {
  flush: () => Promise<boolean>;
  close: () => void;
}

export async function bindCanvasWindow(actions: () => CanvasWindowActions | null) {
  const offSave = await listen<string>(requestSave, async event => {
    const saved = await actions()?.flush().catch(() => false);
    await emit(saveResult, { id: event.payload, saved: saved === true });
  });
  try {
    const offClose = await getCurrentWindow().onCloseRequested(event => {
      event.preventDefault();
      actions()?.close();
    });
    return async () => { await Promise.all([offClose(), offSave()]); };
  } catch (error) {
    offSave();
    throw error;
  }
}
