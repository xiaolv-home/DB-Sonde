import { Editor } from "./CanvasEditor";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { CanvasWindowActions } from "../../lib/platform/canvasWindowSync";
import { createPortal } from "react-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { Database, Plus } from "lucide-react";
import { useApp } from "../../store/appStore";
import { useConfirm } from "../../components/useConfirm";
import { inTauri } from "../../lib/mockBackend";
import { newCanvas, nextName, type CanvasDoc } from "./canvasModel";
import {
  CANVAS_FOCUS_KEY, loadCanvasHistoryAsync, loadCanvasesAsync, pushVersion, takeCanvasFocus, type CanvasHistory,
} from "./canvasRepository";
import { createCanvasLibrary, type CanvasLibrary } from "./canvasLibrary";
import type { FlushCanvas } from "./useCanvasSave";
import { CanvasSidebar } from "./CanvasSidebar";

const warn = (text: string) => useApp.getState().showToast({ kind: "warn", text });

export default function CanvasOverlay({ onClose, standalone = false, windowActions }: {
  onClose: () => void | Promise<void>;
  windowActions?: Ref<CanvasWindowActions>;
  standalone?: boolean;
}) {
  const { askConfirm, confirmDialog } = useConfirm();
  const [docs, setDocs] = useState<CanvasDoc[]>([]);
  const [history, setHistory] = useState<CanvasHistory>({});
  const [library, setLibrary] = useState<CanvasLibrary>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const active = docs.find(d => d.id === activeId);
  const flush = useRef<FlushCanvas>(null);
  const [switching, setSwitching] = useState(false);
  const busy = useRef(false);
  const requested = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoadError("");
    void Promise.all([loadCanvasesAsync(), loadCanvasHistoryAsync().catch(error => {
      if (alive) warn("历史版本读取失败，已暂停写入历史。" + String(error));
      return null;
    })]).then(([loaded, versions]) => {
      if (!alive) return;
      let h = versions;
      if (h) for (const d of loaded) {
        if (!h[d.id]?.length) h = pushVersion(h, d.id, d.nodes, d.edges, d.updatedAt);
      }
      const publish = (list: CanvasDoc[], past: CanvasHistory) => {
        if (alive) { setDocs(list); setHistory(past); }
      };
      publish(loaded, h ?? {});
      const initial = takeCanvasFocus();
      const target = requested.current ?? initial;
      requested.current = target === "new" ? target : null;
      setActiveId(loaded.find(d => d.id === target)?.id ?? loaded[0]?.id ?? null);
      setLibrary(createCanvasLibrary({ docs: loaded, history: h, warn, publish }));
    }).catch(error => { if (alive) setLoadError(String(error)); });
    return () => { alive = false; };
  }, [attempt]);

  // Freeze editing only during navigation, never during ordinary background saves.
  const navigate = async (action: () => Promise<void>, allowDiscard = false) => {
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    try {
      if (flush.current && !await flush.current()) {
        if (!allowDiscard || !await askConfirm("最近的修改未写入画布。仍要离开并放弃这些修改吗？", "保存失败", "放弃修改")) return;
      }
      await action();
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: "画布操作失败。" + String(error) });
    } finally {
      busy.current = false;
      setSwitching(false);
    }
  };

  const create = () => navigate(async () => {
    if (!library) return;
    const doc = newCanvas(nextName(docs.map(d => d.name)));
    await library.update(list => [doc, ...list]);
    setActiveId(doc.id);
    setRenaming(doc.id);
  });
  const open = (id: string) => {
    if (activeId !== id && docs.some(d => d.id === id)) void navigate(async () => setActiveId(id), true);
  };
  const rename = (id: string, name: string) => {
    setRenaming(null);
    const clean = name.trim();
    if (!clean || clean === docs.find(d => d.id === id)?.name) return;
    void library?.update(list => list.map(d => d.id === id ? { ...d, name: clean, updatedAt: Date.now() } : d))
      .catch(error => warn("重命名失败。" + String(error)));
  };
  const copyDoc = (id: string) => navigate(async () => {
    await library?.update(list => {
      const src = list.find(d => d.id === id);
      if (!src) return list;
      const copy = newCanvas(nextName(list.map(d => d.name), src.name + " 副本"));
      return [{ ...copy, nodes: src.nodes, edges: src.edges }, ...list];
    });
  });
  const remove = async (id: string) => {
    const doc = docs.find(d => d.id === id);
    if (busy.current || !doc || !library || !await askConfirm("「" + doc.name + "」会被删除，删除后找不回来。", "删除这张画布？", "删除")) return;
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    try {
      await library.remove(id);
      if (id === activeId) { setActiveId(docs.find(d => d.id !== id)?.id ?? null); setDirty(false); }
    } catch (error) { warn("删除失败。" + String(error)); }
    finally { busy.current = false; setSwitching(false); }
  };
  const close = () => navigate(async () => { await library?.idle(); await onClose(); }, true);
  useImperativeHandle(windowActions, () => ({
    close: () => void close(),
    async flush() {
      if (busy.current || confirmDialog) return false;
      if (flush.current && !await flush.current()) return false;
      await library?.idle();
      return true;
    },
  }));

  const focusRef = useRef<(id: string) => void>(() => {});
  focusRef.current = id => {
    if (!library || busy.current) requested.current = id;
    else if (id === "new") void create();
    else open(id);
  };
  useEffect(() => {
    if (library && !switching && requested.current) {
      const id = requested.current;
      requested.current = null;
      focusRef.current(id);
    }
  }, [library, switching]);
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    if (inTauri) {
      void import("@tauri-apps/api/event").then(({ listen }) =>
        listen<string>("canvas://focus", e => { if (e.payload) focusRef.current(e.payload); }),
      ).then(fn => { if (alive) unlisten = fn; else fn(); });
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === CANVAS_FOCUS_KEY && e.newValue) {
        const id = takeCanvasFocus();
        if (id) focusRef.current(id);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => { alive = false; unlisten?.(); window.removeEventListener("storage", onStorage); };
  }, []);

  return createPortal(
    <div className="cv-overlay" role="dialog" aria-modal="true" aria-label="链路画布">
      <CanvasSidebar
        standalone={standalone}
        docs={docs}
        activeId={activeId}
        dirty={dirty}
        renaming={renaming}
        onClose={() => void close()}
        onCreate={library ? () => void create() : undefined}
        onOpen={open}
        onStartRename={setRenaming}
        onCancelRename={() => setRenaming(null)}
        onCommitRename={rename}
        onCopyDoc={id => void copyDoc(id)}
        onRemoveDoc={id => void remove(id)}
      />
      <main className="cv-main" inert={switching}>
        {!library ? (
          <div className="cv-blank" role={loadError ? "alert" : "status"}>
            <b>{loadError ? "画布读取失败" : "正在读取画布…"}</b>
            {loadError && <><span>{loadError}</span>
              <button className="btn" onClick={() => setAttempt(n => n + 1)}>重试</button></>}
          </div>
        ) : active ? (
          <ReactFlowProvider key={active.id}>
            <Editor doc={active} versions={history[active.id] ?? []} library={library} flushRef={flush} onDirty={setDirty} />
          </ReactFlowProvider>
        ) : (
          <div className="cv-blank">
            <Database size={28} />
            <b>把链路画下来</b>
            <span>自己整理数据链路:摆几张表、几个作业,连上线、配上说明。</span>
            <button className="btn primary" onClick={create}><Plus size={14} /> 新建画布</button>
          </div>
        )}
      </main>
      {confirmDialog}
    </div>,
    document.body,
  );
}
