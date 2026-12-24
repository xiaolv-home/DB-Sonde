import { useCallback, useRef, useState } from "react";
import type { Cell } from "../types";
import type { InsertRow, UndoEntry } from "./resultGridModel";

/** Draft and undo lifetimes are tied to one result epoch, independent of the viewport. */
export function useGridDrafts() {
  const [edits, setEdits] = useState<Map<string, Cell>>(new Map());
  const [colOps, setColOps] = useState<Map<number, Cell>>(new Map());
  /** Newly-added rows awaiting INSERT. `after` is the loaded-row index they
   *  render below (-1 = above the first loaded row); order is display-only. */
  const [inserts, setInserts] = useState<InsertRow[]>([]);
  /** Loaded-row indexes marked for DELETE. */
  const [deletes, setDeletes] = useState<Set<number>>(new Set());
  const undoRef = useRef<UndoEntry[]>([]);
  const dirtyCount = edits.size + colOps.size + inserts.length + deletes.size;

  const undo = useCallback(() => {
    const entry = undoRef.current.pop();
    if (!entry) return;
    switch (entry.kind) {
      case "cells":
        setEdits((prev) => {
          const next = new Map(prev);
          for (const item of entry.items) {
            if (item.had) next.set(item.key, item.value);
            else next.delete(item.key);
          }
          return next;
        });
        return;
      case "col":
        setColOps((prev) => {
          const next = new Map(prev);
          if (entry.had) next.set(entry.column, entry.value);
          else next.delete(entry.column);
          return next;
        });
        if (entry.clearedCells.length) {
          setEdits((prev) => {
            const next = new Map(prev);
            for (const [key, value] of entry.clearedCells) next.set(key, value);
            return next;
          });
        }
        return;
      case "addRow":
        setInserts((prev) => prev.filter((r) => r.key !== entry.key));
        return;
      case "removeInsert":
        setInserts((prev) => [...prev.slice(0, entry.index), entry.row, ...prev.slice(entry.index)]);
        return;
      case "insertCell":
        setInserts((prev) =>
          prev.map((r) =>
            r.key === entry.key ? { ...r, values: r.values.map((v, ci) => (ci === entry.c ? entry.prev : v)) } : r,
          ),
        );
        return;
      case "markDelete":
        setDeletes((prev) => {
          const next = new Set(prev);
          for (const i of entry.indexes) next.delete(i);
          return next;
        });
        return;
      case "unmarkDelete":
        setDeletes((prev) => {
          const next = new Set(prev);
          for (const i of entry.indexes) next.add(i);
          return next;
        });
        return;
    }
  }, []);

  const revertAll = useCallback(() => {
    undoRef.current = [];
    setEdits(new Map());
    setColOps(new Map());
    setInserts([]);
    setDeletes(new Set());
  }, []);

  return {
    edits, setEdits, colOps, setColOps, inserts, setInserts, deletes, setDeletes,
    dirtyCount, undoRef, undo, revertAll,
  };
}
