import { explainCanvasProblem, repairCanvas, type CanvasDoc, type CanvasEdge, type CanvasNode } from "./canvasModel";
import {
  pushVersion, saveCanvasHistoryAsync, saveCanvasesAsync, saveDraft, type CanvasHistory,
} from "./canvasRepository";

export interface CanvasSnapshot { nodes: CanvasNode[]; edges: CanvasEdge[] }
interface Options {
  docs: CanvasDoc[];
  history: CanvasHistory | null;
  publish: (docs: CanvasDoc[], history: CanvasHistory) => void;
  warn: (message: string) => void;
}

/** Both files hold a whole collection. Compute each change against the last confirmed write,
 * including when a rename or delete is requested while autosave is in flight. */
export function createCanvasLibrary({ docs, history, publish, warn }: Options) {
  let writes = Promise.resolve();
  let versions = Promise.resolve();
  function update(change: (current: CanvasDoc[]) => CanvasDoc[],
    after?: (current: CanvasHistory, next: CanvasDoc[]) => CanvasHistory) {
    const result = writes.then(async () => {
      const next = change(docs);
      if (next === docs) return;
      await saveCanvasesAsync(next);
      docs = next;
      if (history && after) {
        const h = after(history, next);
        if (history !== h) {
          history = h;
          versions = versions.then(() => saveCanvasHistoryAsync(h))
            .catch(error => warn("画布已保存，但历史版本保存失败。" + String(error)));
        }
      }
      publish(docs, history ?? {});
    });
    writes = result.catch(() => {});
    return result;
  }

  return {
    update,
    async idle() { await writes; await versions; },
    remove(id: string) {
      return update(current => current.filter(d => d.id !== id), current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    },
    async save(id: string, snapshot: CanvasSnapshot, milestone: boolean) {
      const repaired = repairCanvas(snapshot.nodes, snapshot.edges);
      let draft: CanvasDoc | undefined;
      try {
        await update(current => {
          const old = current.find(d => d.id === id);
          if (!old) throw new Error("这张画布已经被删除了");
          draft = { ...old, ...snapshot, updatedAt: Date.now() };
          const doc = { ...draft, nodes: repaired.nodes, edges: repaired.edges };
          const problem = explainCanvasProblem(doc);
          if (problem) throw new Error(problem);
          return current.map(d => d.id === id ? doc : d);
        }, (current, next) => {
          const doc = next.find(d => d.id === id)!;
          return pushVersion(current, id, doc.nodes, doc.edges, doc.updatedAt, milestone);
        });
        return repaired.fixed;
      } catch (error) {
        if (!draft) throw error;
        const backup = saveDraft(draft) ? "已另存一份本地草稿。" : "草稿也无法写入，请先不要关闭画布。";
        throw new Error(String(error).replace(/^Error:\s*/, "") + "。" + backup);
      }
    },
  };
}

export type CanvasLibrary = ReturnType<typeof createCanvasLibrary>;
