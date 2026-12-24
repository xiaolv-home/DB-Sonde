/* 数据资产里的「链路画布」:列出画过的画布,点一张就打开画布窗口并切到它。
 * 桌面版画布是独立窗口(能和数据库并排看);浏览器预览里没有多窗口,就直接盖在上面。 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { PenTool, Plus, Workflow } from "lucide-react";
import AssetShell from "../assets/AssetShell";
import { api } from "../../lib/api";
import { inTauri } from "../../lib/mockBackend";
import { useApp } from "../../store/appStore";
import { loadCanvasesAsync, requestCanvasFocus } from "./canvasRepository";
import "./canvas.css";
import type { CanvasDoc } from "./canvasModel";
import { useCanvasCenter } from "./canvasCenterStore";

const CanvasOverlay = lazy(() => import("./CanvasOverlay"));

const ago = (ts: number) => {
  const min = Math.round((Date.now() - ts) / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  if (min < 60 * 24) return `${Math.round(min / 60)} 小时前`;
  return new Date(ts).toLocaleDateString();
};

export default function CanvasCenter() {
  const open = useCanvasCenter((s) => s.open);
  const [docs, setDocs] = useState<CanvasDoc[]>([]);
  const [inline, setInline] = useState(false);
  const request = useRef({ id: 0 });
  const [error, setError] = useState("");
  const refreshDocs = () => {
    const current = request.current;
    const id = ++current.id;
    void loadCanvasesAsync(false).then(next => {
      if (id === current.id) { setDocs(next); setError(""); }
    }, reason => {
      if (id === current.id) setError(String(reason));
    });
  };
  // 每次打开都重新读;另一个窗口保存时会发 Tauri canvas://updated 事件(非桌面端退回 storage 事件)
  useEffect(() => {
    if (!open) return;
    const current = request.current;
    let alive = true;
    let unlisten: (() => void) | undefined;
    if (inTauri) {
      void import("@tauri-apps/api/event").then(({ listen }) =>
        listen("canvas://updated", refreshDocs),
      ).then(fn => {
        if (alive) { unlisten = fn; refreshDocs(); } else fn();
      }).catch(() => { if (alive) refreshDocs(); });
    } else refreshDocs();
    const onStorage = (e: StorageEvent) => { if (e.key === "sonde.lineageCanvases.v1") refreshDocs(); };
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      ++current.id;
      unlisten?.();
      window.removeEventListener("storage", onStorage);
    };
  }, [open]);

  /** 打开画布(id 给了就切到那一张;"new" = 新建一张) */
  const launch = (id?: string) => {
    if (!inTauri) {
      if (id) requestCanvasFocus(id);
      setInline(true);
      return;
    }
    api.openCanvasWindow(id).catch((error) => useApp.getState().showToast({ kind: "error", text: `画布窗口打开失败:${String(error)}` }));
  };

  if (!open) return null;
  return (
    <AssetShell
      title="链路画布"
      sub="自己画数据链路:摆表、连线、分组、流动效果。画布在独立窗口里打开,能和数据库并排看。"
      actions={<button className="btn sm primary" onClick={() => launch()}><PenTool size={14} /> 打开画布</button>}
    >
      <div className="cvc-body">
        {error ? (
          <div className="cvc-empty" role="alert">
            <b>读取画布失败</b><span>{error}</span>
            <button className="btn" onClick={refreshDocs}>重试</button>
          </div>
        ) : docs.length === 0 ? (
          <div className="cvc-empty">
            <Workflow size={28} />
            <b>还没有画布</b>
            <span>打开画布,从数据库挑几张表摆上去,连上线,就是一张看得懂的链路图。</span>
            <button className="btn primary" onClick={() => launch("new")}><Plus size={14} /> 新建画布</button>
          </div>
        ) : (
          <div className="cvc-grid">
            {docs.map((d) => (
              <button key={d.id} className="cvc-card" onClick={() => launch(d.id)} title="打开这张画布">
                <Workflow size={18} />
                <b>{d.name}</b>
                <small>{d.nodes.length} 个形状 · {d.edges.length} 条线 · {ago(d.updatedAt)}</small>
              </button>
            ))}
            <button className="cvc-card cvc-new" onClick={() => launch("new")}><Plus size={18} /><b>新建画布</b></button>
          </div>
        )}
      </div>
      {inline && (
        <Suspense fallback={null}>
          <CanvasOverlay onClose={() => { setInline(false); refreshDocs(); }} />
        </Suspense>
      )}
    </AssetShell>
  );
}
