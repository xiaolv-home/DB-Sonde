import { create } from "zustand";
import { clearStorageProblem, getStorageProblems, readStoredJson, readStoredText, writeStoredJson, writeStoredText } from "../lib/jsonStorage";
import { acceptsPreference, defaults, recoverFields, validPreferences, type Preferences } from "../lib/preferenceModel";

export const preferencesKey = "sonde.preferences.v1";

function unreadable() {
  return getStorageProblems().some(issue => issue.key === preferencesKey && issue.kind === "read");
}

function load(): Preferences {
  if (typeof window === "undefined") return defaults;
  let retained: Partial<Preferences> = {};
  const saved = readStoredJson<Partial<Preferences>>(preferencesKey, {}, value => {
    if (validPreferences(value)) return true;
    retained = recoverFields(value);
    return false;
  });
  // Corrupt records remain write-protected. Never guess that the user opted into logging.
  if (unreadable()) return { ...defaults, history: "off", ...retained };
  const prefs = { ...defaults, ...saved };
  // Preserve previous page and summary choices without writing during startup.
  if (saved.pageSize === undefined) {
    const size = Number(readStoredText("dataPageSize", "200", s => acceptsPreference("pageSize", Number(s))));
    if (acceptsPreference("pageSize", size)) prefs.pageSize = size;
  }
  if (saved.aggregate === undefined) {
    const fn = readStoredText<string>("aggFn", "sum", s => acceptsPreference("aggregate", s));
    if (acceptsPreference("aggregate", fn)) prefs.aggregate = fn;
  }
  return prefs;
}

export const usePreferences = create<Preferences>(() => load());

/** Commit once, publish only after durable storage succeeds. jsonStorage reports failures. */
export function updatePreferences(patch: Partial<Preferences>): boolean {
  if (!validPreferences(patch)) return false;
  // Merge against the latest record, including edits made in another window.
  const latest = typeof window === "undefined" ? usePreferences.getState() : load();
  const next = { ...latest, ...patch };
  if (unreadable()) return false;
  try { writeStoredJson(preferencesKey, next); } catch { return false; }
  usePreferences.setState(next);
  return true;
}

/** Explicit repair only. A failed backup must leave the old record intact and protected. */
export function repairPreferences(): boolean {
  // Use the same readable snapshot for the backup and recovery. A read failure
  // must never turn a valid preference record into a set of defaults.
  let present = false;
  const raw = readStoredText<string>(preferencesKey, "", () => { present = true; return true; });
  if (unreadable()) return false;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { /* invalid JSON still needs a backup */ }
  if (!present || validPreferences(value)) {
    usePreferences.setState(load());
    return !unreadable();
  }
  const restored: Preferences = { ...defaults, history: "off", ...recoverFields(value) };
  const prefix = preferencesKey + ".backup.";
  try {
    writeStoredText(prefix + Date.now(), raw);
    // A retry uses a new timestamp, so its success cannot clear the old key automatically.
    for (const issue of getStorageProblems()) {
      if (issue.kind === "write" && issue.key.startsWith(prefix)) clearStorageProblem(issue.key);
    }
    writeStoredJson(preferencesKey, restored);
  } catch {
    usePreferences.setState(load());
    return false;
  }
  usePreferences.setState(restored);
  return true;
}

/** Apply before first paint. CSS changes do not rebuild editors or invalidate grid data. */
export function installPreferenceDisplay() {
  const root = document.documentElement;
  const apply = (prefs: Preferences) => {
    root.style.setProperty("--ui-adjust", (prefs.uiSize - 13) + "px");
    root.style.setProperty("--data-size", prefs.dataSize + "px");
    root.style.setProperty("--sql-size", prefs.sqlSize + "px");
    root.style.setProperty("--sql-line-height", String(prefs.sqlLineHeight));
    root.style.setProperty("--py-size", prefs.pySize + "px");
    root.style.setProperty("--py-output-size", prefs.pyOutputSize + "px");
    root.dataset.sqlFont = prefs.sqlFont;
    root.dataset.reduceMotion = String(prefs.reduceMotion);
    root.dataset.statusBar = String(prefs.statusBar);
  };
  apply(usePreferences.getState());
  const unsubscribe = usePreferences.subscribe(apply);
  const sync = (event: StorageEvent) => {
    if (event.key === preferencesKey || event.key === null) usePreferences.setState(load());
  };
  window.addEventListener("storage", sync);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", sync);
  };
}
