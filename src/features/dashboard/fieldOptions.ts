import type { DimensionValues } from "./dataService";
import type { DbKind, QueryResult } from "../../types";
import type { DashboardWidget, DashboardRuntimeData } from "./domain";
import { compareText } from "../../lib/collate";

/** A cold menu can offer actual choices before the distinct query returns.
 * Keep this sample local: a filtered card cannot supply a complete shared list. */
export function immediateChoices(widget: DashboardWidget, field: string, result?: QueryResult) {
  const values = new Set<string>(widget.options.lockedScope?.filters?.[field] ?? []);
  for (const c of widget.bindings.conditions ?? []) {
    if (c.field === field && !c.agg && (c.op === "in" || c.op === "eq")) {
      for (const v of c.values) if (v) values.add(v);
    }
  }
  const ci = result?.columns.findIndex(c => c.name === field) ?? -1;
  if (result && ci >= 0) {
    // Bound work on the UI thread even for a 200k-row table.
    const count = Math.min(result.rows.length, 5000);
    for (let i = 0; i < count && values.size < 1000; i++) {
      const v = result.rows[i][ci];
      if (v != null && v !== "") values.add(String(v));
    }
  }
  return [...values].sort(compareText);
}

/** A dimension may be visible on another card, for example the store table
 * next to a regional pie. Only draw candidates from the same dataset. */
export function dashboardChoices(widgets: DashboardWidget[], runtime: Record<string, DashboardRuntimeData>,
  datasetId: string, field: string) {
  const values = new Set<string>();
  for (const w of widgets) {
    if (w.datasetId !== datasetId || !w.visible) continue;
    const result = runtime[w.id]?.result;
    for (const v of immediateChoices(w, field, result)) values.add(v);
    if (values.size >= 1000) break;
  }
  return [...values].sort(compareText).slice(0, 1000);
}

export interface FieldValues extends DimensionValues {
  loading: boolean;
  failed?: boolean;
}

export const EMPTY: FieldValues = { values: [], truncated: false, loading: false };
type Listener = () => void;
type Read = () => Promise<DimensionValues>;

/** The UI holds sorted choices, never raw result sets. Identical requests still use queryRuntime. */
export function createFieldOptions(now: () => number = Date.now) {
  const listeners = new Set<Listener>();
  const pending = new Map<string, Promise<void>>();
  const expires = new Map<string, number>();
  let snapshot = new Map<string, FieldValues>();
  function publish(field: string, next: FieldValues) {
    snapshot = new Map(snapshot);
    snapshot.delete(field);
    snapshot.set(field, next);
    for (const name of snapshot.keys()) {
      if (snapshot.size <= 64) break;
      if (snapshot.get(name)?.loading) continue;
      snapshot.delete(name);
      expires.delete(name);
    }
    listeners.forEach(notify => notify());
  }

  function load(field: string, read: Read) {
    const existing = pending.get(field);
    if (existing) return existing;
    if ((expires.get(field) ?? 0) > now()) return Promise.resolve();
    const previous = snapshot.get(field) ?? EMPTY;
    const work = Promise.resolve().then(read).then(result => {
      expires.set(field, now() + 300_000);
      publish(field, { ...result, loading: false });
    }, () => {
      publish(field, { ...previous, loading: false, failed: true });
    }).finally(() => { pending.delete(field); });
    pending.set(field, work);
    publish(field, { ...previous, failed: false, loading: true });
    return work;
  }

  return {
    load,
    snapshot: () => snapshot,
    subscribe(notify: Listener) { listeners.add(notify); return () => { listeners.delete(notify); }; },
  };
}

// Immutable dataset identities isolate edits, connection changes and compiled-only sources.
// After a refresh, a late reply can only update its detached generation.
export function createOptionRegistry() {
  const sources = new WeakMap<object, { kind?: DbKind; options: ReturnType<typeof createFieldOptions> }>();
  return (source: object, kind?: DbKind) => {
    const cached = sources.get(source);
    if (cached && cached.kind === kind) return cached.options;
    const options = createFieldOptions();
    sources.set(source, { kind, options });
    return options;
  };
}

let registry = createOptionRegistry();
const resets = new Set<Listener>();
export const fieldOptions = {
  current: () => registry,
  subscribe(notify: Listener) { resets.add(notify); return () => { resets.delete(notify); }; },
  clear() {
    registry = createOptionRegistry();
    resets.forEach(notify => notify());
  },
};

/** One background read at a time leaves room for interactive reads in the shared gate. */
export function createPreloadQueue() {
  const waiting = new Map<() => Promise<void>, () => void>();
  let running = false;
  async function pump() {
    if (running) return;
    running = true;
    try {
      for (const [job] of waiting) {
        // The database may still be finishing the old read. Stop waiting for it
        // once its menu leaves the viewport or switches source. The SQL gate
        // still limits all outstanding reads, even detached ones.
        await new Promise<void>(resolve => {
          waiting.set(job, resolve);
          job().then(resolve, resolve);
        });
        waiting.delete(job);
      }
    } finally { running = false; }
  }
  return (job: () => Promise<void>) => {
    waiting.set(job, () => {});
    void pump();
    return () => {
      waiting.get(job)?.();
      waiting.delete(job);
    };
  };
}
