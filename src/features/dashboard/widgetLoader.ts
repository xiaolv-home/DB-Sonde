import type { QueryResult } from "../../types";
import type { DashboardDataset, DashboardRuntimeData } from "./domain";
import { comparisonDataset, type WidgetRead } from "./widgetPlan";

type Read = (plan: WidgetRead, dataset: DashboardDataset) => Promise<QueryResult>;
type Comparison = "period" | "year";
type Entry = { plan: WidgetRead; data: DashboardRuntimeData; ready: boolean; started: boolean; pending?: Comparison[] };
const MAX_READS = 3;

/** Per-workspace queue. Superseded jobs are discarded before reaching the
 * shared connection gate. Results from running jobs belong to that entry only. */
export function createWidgetLoader(publish: (runtime: Record<string, DashboardRuntimeData>) => void) {
  const entries = new Map<string, Entry>();
  let owner: string | undefined;
  let version = -1;
  let metrics: unknown;
  let read: Read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = 0;
  let disposed = false;

  function emit() {
    if (!disposed) publish(Object.fromEntries(Array.from(entries, ([id, entry]) => [id, entry.data])));
  }
  function current(entry: Entry) {
    return !disposed && entries.get(entry.plan.id) === entry;
  }
  async function run(entry: Entry, kind?: Comparison) {
    const { plan } = entry;
    try {
      const dataset = kind ? comparisonDataset(plan.dataset, kind, plan.dateLimit) : plan.dataset;
      if (!dataset) return;
      const result = await read(plan, dataset);
      if (!current(entry)) return;
      if (kind) {
        entry.data = { ...entry.data, comparison: { ...entry.data.comparison, [kind]: result } };
      } else {
        entry.data = { loading: false, result };
        if (plan.compare && result.rows.length) entry.pending = ["period", "year"];
      }
      emit();
    } catch (error) {
      // Optional comparisons must never hide a successfully loaded primary value.
      if (!current(entry) || kind) return;
      entry.data = { ...entry.data, loading: false, error: String(error) };
      emit();
    }
  }
  function start(entry: Entry, kind?: Comparison) {
    running++;
    void run(entry, kind).finally(() => { running--; pump(); });
  }
  function pump() {
    if (disposed) return;
    for (const entry of entries.values()) {
      if (running >= MAX_READS) return;
      if (entry.started || !entry.ready) continue;
      entry.started = true;
      start(entry);
    }
    // Fill remaining slots with comparisons only after all ready cards
    // have had a chance to fetch their main data.
    for (const entry of entries.values()) {
      while (entry.pending?.length && running < MAX_READS) start(entry, entry.pending.shift());
      if (running >= MAX_READS) return;
    }
  }
  function replace(plan: WidgetRead, ready: boolean, previous?: DashboardRuntimeData) {
    entries.set(plan.id, {
      plan, ready, started: false, data: { result: previous?.result, comparison: previous?.comparison, loading: true },
    });
  }
  function sync(id: string | undefined, plans: WidgetRead[], revision: number, catalog: unknown, execute: Read) {
    const switched = owner !== id;
    const refresh = version !== revision;
    let changed = switched;
    if (switched) { entries.clear(); clearTimeout(timer); }
    const ids = new Set(plans.map(plan => plan.id));
    for (const key of entries.keys()) if (!ids.has(key)) { entries.delete(key); changed = true; }
    let delay = 0;
    for (const plan of plans) {
      const old = entries.get(plan.id);
      const same = old?.plan.key === plan.key && (!plan.dataset.metricIds || metrics === catalog);
      if (same && !refresh) continue;
      const immediate = switched || refresh || !old;
      if (!immediate) delay = Math.max(delay, plan.filters.some(f => f.kind === "text") ? 180 : 65);
      replace(plan, immediate, same ? old?.data : undefined);
      changed = true;
    }
    owner = id;
    version = revision;
    metrics = catalog;
    read = execute;
    if (!changed) return;
    if (delay) {
      clearTimeout(timer);
      timer = setTimeout(() => { for (const e of entries.values()) e.ready = true; pump(); }, delay);
    }
    emit();
    pump();
  }
  function retry(id: string) {
    const entry = entries.get(id);
    if (!entry?.data.error) return;
    replace(entry.plan, true, entry.data);
    emit();
    pump();
  }
  return { sync, retry, dispose() { disposed = true; clearTimeout(timer); entries.clear(); } };
}
