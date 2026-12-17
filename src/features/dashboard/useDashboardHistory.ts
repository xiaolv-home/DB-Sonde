import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { DashboardDocument } from "./domain";

const MAX_HISTORY = 60;

/** Edits produce immutable document snapshots. Retain only references so a
 * large inline image or dataset is not copied for every move or key press. */
export function useDashboardHistory(
  document: DashboardDocument | undefined,
  setDocument: Dispatch<SetStateAction<DashboardDocument | undefined>>,
  markDirty: () => void,
) {
  const current = useRef(document);
  const past = useRef<DashboardDocument[]>([]);
  const future = useRef<DashboardDocument[]>([]);
  const [sizes, setSizes] = useState([0, 0]);
  useLayoutEffect(() => { current.current = document; }, [document]);

  const clearHistory = useCallback(() => {
    past.current = [];
    future.current = [];
    setSizes([0, 0]);
  }, []);

  const commit = useCallback((updated: DashboardDocument) => {
    const next = { ...updated, status: "draft" as const };
    current.current = next;
    setDocument(next);
    setSizes([past.current.length, future.current.length]);
    markDirty();
  }, [markDirty, setDocument]);

  const updateDocument = useCallback((update: (doc: DashboardDocument) => DashboardDocument) => {
    const previous = current.current;
    if (!previous) return;
    const updated = update(previous);
    if (updated === previous) return;
    past.current.push(previous);
    if (past.current.length > MAX_HISTORY) past.current.shift();
    future.current = [];
    commit(updated);
  }, [commit]);

  function travel(from: DashboardDocument[], to: DashboardDocument[]) {
    const next = from.pop();
    if (!next || !current.current) return;
    to.push(current.current);
    commit({ ...next, revision: current.current.revision });
    return next;
  }

  return {
    canUndo: sizes[0] > 0,
    canRedo: sizes[1] > 0,
    currentDocument: useCallback(() => current.current, []),
    clearHistory,
    undo: () => travel(past.current, future.current),
    redo: () => travel(future.current, past.current),
    updateDocument,
  };
}
