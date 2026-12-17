import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TranslationKey } from "../../i18n";
import type { Metric } from "../metrics/metricsStore";
import type { DashboardDataset, DashboardDocument, DashboardDrillFilter, DashboardRuntimeData } from "./domain";
import type { DashboardFilterValues } from "./filtering";
import { executeDataset } from "./query";
import { planWidgetReads, type ComponentFilterValueMap, type DrillPathMap } from "./widgetPlan";
import { createWidgetLoader } from "./widgetLoader";
export { shiftScope, componentQueryDataset, componentQueryFilters } from "./widgetPlan";
export type { ComponentFilterValue, ComponentFilterValueMap, DrillPath, DrillPathMap } from "./widgetPlan";

type Translate = (key: TranslationKey, variables?: Record<string, string | number>) => string;
type RuntimeMap = Record<string, DashboardRuntimeData>;

export function useDashboardRuntime(
  document: DashboardDocument | undefined, catalog: Metric[], revision: number, t: Translate,
  filters: DashboardFilterValues, drill: DashboardDrillFilter | undefined,
  components: ComponentFilterValueMap, paths: DrillPathMap, preview: boolean,
) {
  const [runtime, setRuntime] = useState<RuntimeMap>({});
  const plans = useMemo(() => document
    ? planWidgetReads(document, filters, drill, components, paths, preview)
    : [], [document, filters, drill, components, paths, preview]);
  const loader = useRef<ReturnType<typeof createWidgetLoader> | null>(null);
  useLayoutEffect(() => {
    const instance = createWidgetLoader(setRuntime);
    loader.current = instance;
    return () => { instance.dispose(); loader.current = null; };
  }, []);
  useLayoutEffect(() => {
    loader.current?.sync(document?.id, plans, revision, catalog,
      (plan, dataset) => executeDataset(dataset, t, plan.rows, plan.filters, 120, catalog));
  }, [plans, document?.id, revision, catalog, t]);
  const retry = useCallback((id: string) => loader.current?.retry(id), []);
  return { runtime, retry };
}


/**
 * 把四路运行时合成画布真正要用的那一份。
 *
 * 一个数据集同时可能有:基础取数、带筛选的取数、下钻取数、同环比对比;
 * 组件级筛选还会再产生一份按 widgetId 的。优先级从窄到宽 ——
 * 下钻 > 组件筛选 > 全局筛选 > 基础。
 *
 * 从 DashboardWorkspace 搬出来的纯函数:输入输出都是数据,和 React 无关,
 * 所以能直接断言测。组件那边留一层 useMemo 就行。
 */
export function mergeCanvasRuntime(
  document: DashboardDocument,
  parts: {
    runtime: Record<string, DashboardRuntimeData>;
    filteredRuntime: Record<string, DashboardRuntimeData>;
    drillRuntime: Record<string, DashboardRuntimeData>;
    componentRuntime: Record<string, DashboardRuntimeData>;
    comparisonRuntime: Record<string, DashboardRuntimeData["comparison"]>;
  },
  activeFilters: (dataset: DashboardDataset) => unknown[],
): Record<string, DashboardRuntimeData> {
  const byDataset = Object.fromEntries(document.datasets.map((dataset) => {
    const active = activeFilters(dataset);
    // 下钻组件用 drillRuntime 覆盖基础/筛选运行时;否则按是否有生效筛选二选一。
    const base = parts.drillRuntime[dataset.id]
      ?? (active.length > 0
        ? parts.filteredRuntime[dataset.id] ?? { loading: true }
        : parts.runtime[dataset.id] ?? { loading: Boolean(dataset.metricIds || (dataset.connectionId && dataset.sql.trim())) });
    const comparison = parts.comparisonRuntime[dataset.id];
    return [dataset.id, comparison ? { ...base, comparison } : base];
  }));
  const byWidget = Object.fromEntries(Object.entries(parts.componentRuntime).map(([widgetId, data]) => {
    const widget = document.widgets.find((item) => item.id === widgetId);
    const comparison = widget ? parts.comparisonRuntime[widget.id] ?? parts.comparisonRuntime[widget.datasetId] : undefined;
    return [widgetId, comparison ? { ...data, comparison } : data];
  }));
  return { ...byDataset, ...byWidget };
}

/** 往下钻一层。已经到最深一层时返回 null(调用方据此不动)。纯函数,好测。 */
/**
 * 再钻一层。
 *
 * `dimensions` 是下钻链(往下能钻到哪几层),`current` 是这个组件现在按什么分组 ——
 * 点中的那个值属于 current,不属于链里的任何一层。原来记成 dimensions[path.length],
 * 等于假设链的第一项就是当前维度;界面允许你选别的,一选就错位:筛选条件挂到了
 * 另一个字段上,数字全不对。
 */
export function nextDrillPath(
  dimensions: string[],
  path: { dimension: string; value: string }[],
  value: string,
  current: string,
): { dimension: string; value: string }[] | null {
  if (path.length >= dimensions.length) return null;
  const dimension = path.length === 0 ? current : dimensions[path.length - 1];
  if (!dimension) return null;
  return [...path, { dimension, value }];
}
