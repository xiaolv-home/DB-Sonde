import { Editor } from "./CanvasEditor";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { Database, Plus } from "lucide-react";
import { useApp } from "../../store/appStore";
import { useConfirm } from "../../components/useConfirm";
import { inTauri } from "../../lib/mockBackend";
import {
  explainCanvasProblem,
  repairCanvas,
  newCanvas,
  nextName,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
} from "./canvasModel";
import {
  CANVAS_FOCUS_KEY,
  canvasHistoryRepository,
  canvasRepository,
  loadCanvasHistoryAsync,
  loadCanvasesAsync,
  pushVersion,
  saveCanvasHistoryAsync,
  saveCanvasesAsync,
  saveDraft,
  takeCanvasFocus,
  type CanvasHistory,
} from "./canvasRepository";
import { CanvasSidebar } from "./CanvasSidebar";

/* ---------- 外层:画布列表 + 编辑器,全屏盖在数据资产上面 ---------- */
export default function CanvasOverlay({ onClose, standalone = false }: {
  onClose: () => void;
  /** 在独立窗口里:左上角是「关闭窗口」,不是「返回」 */
  standalone?: boolean;
}) {
  const { askConfirm, confirmDialog } = useConfirm();
  const [docs, setDocs] = useState<CanvasDoc[]>(() => inTauri ? [] : canvasRepository.load());
  /* 编辑器卸载时(离开画布那一刻)还要存一次,那时这里的 state 可能已经不是最新的 —— 存盘一律从 ref 取 */
  const docsRef = useRef(docs); docsRef.current = docs;
  const [history, setHistory] = useState<CanvasHistory>(() => {
    if (inTauri) return {};
    let h = canvasHistoryRepository.load();
    for (const d of docs) if (!h[d.id]?.length) h = pushVersion(h, d.id, d.nodes, d.edges, d.updatedAt);
    return h;
  });
  const historyRef = useRef(history); historyRef.current = history;
  const [activeId, setActiveId] = useState<string | null>(() => docs[0]?.id ?? null);
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const onEditorState = useCallback((st: { dirty: boolean; failed: boolean }) => { setDirty(st.dirty); setSaveFailed(st.failed); }, []);
  const [renaming, setRenaming] = useState<string | null>(null);
  const active = docs.find((d) => d.id === activeId) ?? null;

  const persist = useCallback((next: CanvasDoc[]) => {
    try {
      if (!inTauri) canvasRepository.save(next);
      else void saveCanvasesAsync(next).catch((err) => useApp.getState().showToast({ kind: "error", text: `画布保存失败:${String(err)}` }));
      docsRef.current = next;
      setDocs(next);
      return true;
    } catch (error) {
      useApp.getState().showToast({ kind: "error", text: `画布保存失败:${String(error)}` });
      return false;
    }
  }, []);
  const forgetHistory = (id: string) => {
    const { [id]: _gone, ...rest } = historyRef.current;
    void _gone;
    historyRef.current = rest;
    setHistory(rest);
    try { void saveCanvasHistoryAsync(rest); } catch { /* 历史写不进去不影响画布本身 */ }
  };
  /* 平时离开画布不用问:编辑器卸载时会把最后的改动存上。只有上一次保存失败了才拦一下 */
  const guard = async (): Promise<boolean> =>
    !saveFailed || askConfirm("这张画布最近的修改没保存上(原因见画布顶上的红条),已经另存了一份草稿。仍要离开吗?", "修改没保存上", "仍要离开");

  const create = async () => {
    if (!(await guard())) return;
    const current = docsRef.current;
    const doc = newCanvas(nextName(current.map((d) => d.name)));
    if (persist([doc, ...current])) { setActiveId(doc.id); setDirty(false); setRenaming(doc.id); }
  };
  const open = async (id: string) => {
    if (id === activeId || !(await guard())) return;
    setActiveId(id); setDirty(false);
  };
  const rename = (id: string, name: string) => {
    setRenaming(null);
    const clean = name.trim();
    if (!clean) return;
    persist(docs.map((d) => d.id === id ? { ...d, name: clean, updatedAt: Date.now() } : d));
  };
  const copyDoc = (id: string) => {
    const src = docs.find((d) => d.id === id);
    if (!src) return;
    const now = Date.now();
    const copy = { ...newCanvas(nextName(docs.map((d) => d.name), `${src.name} 副本`), now), nodes: src.nodes, edges: src.edges };
    persist([copy, ...docs]);
  };
  const remove = async (id: string) => {
    const doc = docs.find((d) => d.id === id);
    if (!doc || !(await askConfirm(`「${doc.name}」会被删除,删除后找不回来。`, "删除这张画布?", "删除"))) return;
    const next = docs.filter((d) => d.id !== id);
    if (persist(next)) {
      forgetHistory(id);
      if (id === activeId) { setActiveId(next[0]?.id ?? null); setDirty(false); }
    }
  };
  /** 存一张画布。存之前先把能自动修的修掉;还是不合格就原样另存草稿,并说清楚哪里不对 */
  const save = useCallback((docId: string, nodes: CanvasNode[], edges: CanvasEdge[], milestone: boolean): { ok: boolean; fixed: string[]; error?: string } => {
    const current = docsRef.current;
    const old = current.find((d) => d.id === docId);
    if (!old) return { ok: false, fixed: [], error: "这张画布已经被删除了" };
    const repaired = repairCanvas(nodes, edges);
    const doc: CanvasDoc = { ...old, nodes: repaired.nodes, edges: repaired.edges, updatedAt: Date.now() };
    const problem = explainCanvasProblem(doc);
    if (problem) {
      saveDraft({ ...old, nodes, edges, updatedAt: Date.now() });
      return { ok: false, fixed: repaired.fixed, error: problem };
    }
    const next = current.map((d) => d.id === docId ? doc : d);
    try {
      if (!inTauri) canvasRepository.save(next);
      else void saveCanvasesAsync(next).catch((err) => { saveDraft(doc); useApp.getState().showToast({ kind: "error", text: `画布存盘失败:${String(err)}` }); });
    } catch (error) {
      saveDraft(doc);
      return { ok: false, fixed: repaired.fixed, error: String(error) };
    }
    docsRef.current = next;
    setDocs(next);
    try {
      const h = pushVersion(historyRef.current, docId, doc.nodes, doc.edges, doc.updatedAt, milestone);
      if (h !== historyRef.current) { historyRef.current = h; setHistory(h); void saveCanvasHistoryAsync(h); }
    } catch { /* 历史写不进去不影响画布本身 */ }
    return { ok: true, fixed: repaired.fixed };
  }, []);
  const close = async () => { if (await guard()) onClose(); };
  /* 主窗口在「数据资产 → 链路画布」里点了某一张(或「新建」):桌面端走原生 Tauri 事件 + 初始化注入,浏览器模式走 storage 兜底 */
  const focusRef = useRef<(id: string) => void>(() => {});
  focusRef.current = (id) => { if (id === "new") void create(); else if (docsRef.current.some((d) => d.id === id)) void open(id); };
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void Promise.all([loadCanvasesAsync(), loadCanvasHistoryAsync()]).then(([loadedDocs, loadedHist]) => {
      if (!alive) return;
      let h = loadedHist;
      for (const d of loadedDocs) if (!h[d.id]?.length) h = pushVersion(h, d.id, d.nodes, d.edges, d.updatedAt);
      docsRef.current = loadedDocs;
      historyRef.current = h;
      setDocs(loadedDocs);
      setHistory(h);
      setActiveId((prev) => prev ?? loadedDocs[0]?.id ?? null);
      const initialFocus = takeCanvasFocus();
      if (initialFocus) focusRef.current(initialFocus);
    });
    if (inTauri) {
      void import("@tauri-apps/api/event").then(({ listen }) =>
        listen<string>("canvas://focus", (e) => { if (e.payload) focusRef.current(e.payload); }),
      ).then((fn) => { if (alive) unlisten = fn; else fn(); });
    }
    const onStorage = (e: StorageEvent) => { if (e.key === CANVAS_FOCUS_KEY && e.newValue) { const id = takeCanvasFocus(); if (id) focusRef.current(id); } };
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
        onCreate={() => void create()}
        onOpen={(id) => void open(id)}
        onStartRename={setRenaming}
        onCancelRename={() => setRenaming(null)}
        onCommitRename={rename}
        onCopyDoc={copyDoc}
        onRemoveDoc={(id) => void remove(id)}
      />
      <main className="cv-main">
        {active ? (
          <ReactFlowProvider key={active.id}>
            <Editor doc={active} versions={history[active.id] ?? []} onSave={save} onDirty={onEditorState} />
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
