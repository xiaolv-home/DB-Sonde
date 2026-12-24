import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useApp } from "../../store/appStore";
import { useDatasets } from "../datasets/datasetsStore";
import { datasetDimensionValues, dimensionValues } from "./dataService";
import type { executeDataset } from "./query";
import type { DashboardDataset } from "./domain";
import { createPreloadQueue, EMPTY, fieldOptions } from "./fieldOptions";

export type { FieldValues } from "./fieldOptions";
const unavailable = {};
const enqueue = createPreloadQueue();

export function useFieldValues(
  datasetId: string | undefined,
  compiled: DashboardDataset | undefined,
  translateError: Parameters<typeof executeDataset>[1],
) {
  const dataset = useDatasets(s => s.datasets.find(item => item.id === datasetId));
  // 展示完整候选。战区、督导等限制在组件明细聚合之前同时生效。
  const source = dataset ?? compiled;
  const kind = useApp(s => s.connections.find(c => c.id === source?.connectionId)?.kind);
  const registry = useSyncExternalStore(fieldOptions.subscribe, fieldOptions.current);
  const options = registry(source ?? unavailable, kind);
  const map = useSyncExternalStore(options.subscribe, options.snapshot);
  useEffect(() => { void useDatasets.getState().ensureLoaded(); }, []);

  const load = useCallback((field: string) => {
    if (!source) return Promise.resolve();
    return options.load(field, () => "source" in source
      ? datasetDimensionValues(source, field, kind, translateError)
      : dimensionValues(source, field, translateError));
  }, [source, options, kind, translateError]);

  return { sourceKey: options, valuesOf: (field: string) => map.get(field) ?? EMPTY, load };
}

/** Only mounted filters approaching the viewport warm up. Input bypasses this queue. */
export function useFilterPreload<T extends HTMLElement>(fields: string[], load: (field: string) => Promise<void>) {
  const ref = useRef<T>(null);
  const key = JSON.stringify(fields);
  useEffect(() => {
    const target = ref.current;
    if (!target || key === "[]") return;
    const names: string[] = JSON.parse(key);
    let cancel: Array<() => void> = [];
    const stop = () => {
      cancel.forEach(remove => remove());
      cancel = [];
    };
    const schedule = () => {
      if (!cancel.length) cancel = names.map(field => enqueue(() => load(field)));
    };
    if (typeof IntersectionObserver === "undefined") {
      schedule();
      return stop;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) schedule();
      else stop();
    }, { rootMargin: "100px" });
    // Start immediately on first paint. The observer also handles scrolling
    // and cards in tabs which were initially hidden.
    const rect = target.getBoundingClientRect();
    if (rect.width && rect.height && rect.bottom >= 0 && rect.top <= window.innerHeight) schedule();
    observer.observe(target);
    return () => { observer.disconnect(); stop(); };
  }, [key, load]);
  return ref;
}
