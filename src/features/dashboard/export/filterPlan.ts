import type { DashboardDataset, DashboardWidget } from "../domain";
import type { WidgetQuery } from "../../datasets/widgetQuery";
import { dateFilterFieldsOf } from "../componentFilterFields";

export interface FilterPlan {
  dimensions: string[];
  fields: string[];
  day?: string;
  measures: { field: string; agg: string; weight?: string }[];
  orderBy?: WidgetQuery["orderBy"];
  topN?: number;
}

type ExportPlan = { dataset: DashboardDataset; plan: FilterPlan } | { reason: string } | undefined;

/** Keep only the grouping keys needed by the viewer. The SQL retains all source
 * restrictions. Only the presentation limit is deferred until after filtering. */
export function planOfflineFilters(widget: DashboardWidget, dataset: DashboardDataset, drill: string[]): ExportPlan {
  if (!widget.filtersEnabled || !widget.filterFields?.length) return;
  const from = dataset.compiledFrom;
  if (!from) return;
  const q = from.query;
  const dates = dateFilterFieldsOf(widget, dataset);
  const exposed = new Set(from.dataset.fields.filter(f => !f.hidden).map(f => f.name));
  const fields = [...new Set(widget.filterFields.filter(f => f !== "date" && !dates.includes(f) && exposed.has(f)))];
  if (!dates.length && !fields.length) return;
  if (widget.filterFields.some(f => !fields.includes(f) && !dates.includes(f))) {
    return { reason: "部分筛选字段已移除" };
  }
  if (q.conditions?.some(c => c.agg)) return { reason: "汇总条件须由数据库判断" };
  if (q.measures.some(m => m.agg === "count_distinct")) return { reason: "去重计数无法跨日期直接累加" };
  if (drill.some(name => !exposed.has(name))) return { reason: "下钻字段已移除" };

  const dimensions = [...new Set([...q.dimensions, ...fields, ...drill])];
  const uniqueName = (prefix: string) => {
    let name = prefix;
    while (exposed.has(name)) name += "_";
    exposed.add(name);
    return name;
  };
  const axis = q.dateField ?? q.dateRange?.field;
  const dayBucket = dates.length && axis ? { field: axis, alias: uniqueName("sonde_day") } : undefined;
  const measures = q.measures.slice();
  const metrics = q.measures.map(({ field, agg }) => {
    // AVG must be recombined using its non-null count, including when the
    // averages contain zero, or a store only has a single observation.
    const weight = agg === "avg" ? uniqueName("sonde_n") : undefined;
    if (weight) measures.push({ field, agg: "count", alias: weight });
    return { field, agg, weight };
  });
  const query = { ...q, dimensions, dayBucket, measures, topN: 0, limit: undefined, orderBy: undefined };
  return {
    dataset: { ...dataset, groupBy: undefined, compiledFrom: { ...from, query } },
    plan: { dimensions: q.dimensions, measures: metrics, fields, day: dayBucket?.alias, orderBy: q.orderBy, topN: q.topN },
  };
}
