import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useApp } from "../../store/appStore";
import { contentKey } from "./canvasModel";
import type { CanvasLibrary, CanvasSnapshot } from "./canvasLibrary";

export type FlushCanvas = () => Promise<boolean>;

/** One editor instance per document. A late completion only acknowledges its own snapshot. */
export function useCanvasSave(id: string, snapshot: () => CanvasSnapshot, currentKey: string,
  library: CanvasLibrary, flushRef: Ref<FlushCanvas>, onDirty: (value: boolean) => void) {
  const [savedKey, setSavedKey] = useState(currentKey);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const confirmed = useRef(currentKey);
  const milestoneRef = useRef(false);
  const pending = useRef<{ key: string; result: Promise<boolean> } | null>(null);
  const dirty = currentKey !== savedKey || saving;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);

  const save = useCallback((auto = false) => {
    const data = snapshot();
    const key = contentKey({ name: "", ...data });
    if (pending.current?.key === key) return pending.current.result;
    if (auto && !pending.current && confirmed.current === key) return Promise.resolve(true);
    const milestone = milestoneRef.current;
    milestoneRef.current = false;
    setSaving(true);
    const result = library.save(id, data, milestone).then(fixed => {
      confirmed.current = key;
      setSavedKey(key);
      setSaveError("");
      if (!auto && contentKey({ name: "", ...snapshot() }) === key) {
        useApp.getState().showToast({ kind: "success", text: fixed.length ? "画布已保存，已修复 " + fixed.length + " 处" : "画布已保存" });
      }
      return true;
    }, reason => {
      if (milestone) milestoneRef.current = true;
      if (confirmed.current === contentKey({ name: "", ...snapshot() }) && key !== confirmed.current) {
        setSaveError("");
        return true;
      }
      setSaveError(String(reason).replace(/^Error:\s*/, ""));
      return false;
    }).finally(() => {
      if (pending.current?.result === result) {
        pending.current = null;
        setSaving(false);
      }
    });
    pending.current = { key, result };
    return result;
  }, [id, library, snapshot]);

  const flush = useCallback(async () => {
    // Edits (including undo back to the original) can arrive while the disk write is pending.
    while (pending.current || confirmed.current !== contentKey({ name: "", ...snapshot() })) {
      if (!await save(true)) return false;
    }
    return true;
  }, [save, snapshot]);
  useImperativeHandle(flushRef, () => flush, [flush]);

  useEffect(() => {
    if (currentKey === confirmed.current && !pending.current) {
      setSaveError("");
      return;
    }
    const timer = window.setTimeout(() => void save(true), 800);
    return () => window.clearTimeout(timer);
  }, [currentKey, save]);
  useEffect(() => {
    const leave = () => { void flush(); };
    window.addEventListener("pagehide", leave);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("beforeunload", leave);
    };
  }, [flush]);
  return { save, dirty, saveError, milestoneRef };
}
