import { create } from "zustand";
import { readStoredJson, writeStoredJson } from "../../../lib/jsonStorage";

const key = "dashboard.inspectorOpen";

// A local view preference shared by dashboard tabs, independent of selection and undo.
export const useInspectorVisibility = create<{ open: boolean; toggle: () => void }>((set, get) => ({
  open: readStoredJson<boolean>(key, true, value => typeof value === "boolean"),
  toggle: () => {
    const open = !get().open;
    set({ open });
    try { writeStoredJson(key, open); } catch { /* Keep the session preference if storage is unavailable. */ }
  },
}));
