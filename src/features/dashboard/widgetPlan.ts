import { defaultMetricScope, type QueryScope } from "../metrics/queryPlan";
import { isStaticWidget, type DashboardComponentFilterField, type DashboardDataset, type DashboardDocument, type DashboardDrillFilter, type DashboardWidget } from "./domain";
import { datasetOf } from "./resolveDatasets";
import { activeDashboardFilters, type DashboardFilterValues } from "./filtering";
import { dateFilterFieldsOf } from "./componentFilterFields";
import { datasetDates, emptyDates, intersectDates, viewerDates, type DateWindow } from "./dateWindow";
import { utcDay } from "../../lib/dates";

export interface ComponentFilterValue {
  start?: string;
  end?: string;
  selections: Record<string, string[]>;
}
export type ComponentFilterValueMap = Record<string, ComponentFilterValue>;

/** 数据集是否可取数(语义数据集或"连接+SQL"就绪)。 */
function datasetReady(dataset: DashboardDocument["datasets"][number]): boolean {
  return Boolean(dataset.metricIds) || Boolean(dataset.connectionId && dataset.sql.trim());
}
const SOH = String.fromCharCode(1);

const TABLE_ROWS = 200_000;
const CHART_ROWS = 5_000;
/** A viewer narrows the actual query window. No date bound means all dates, not this month. */
export function componentQueryDataset(dataset: DashboardDataset, value: ComponentFilterValue | undefined): DashboardDataset {
  if (!value?.start && !value?.end) return dataset;
  const effective = viewerDates(dataset, value);
  if (!effective) return dataset;
  return { ...dataset, usesDefaultDates: false, metricScope: { ...dataset.metricScope, ...effective } };
}

export function componentQueryFilters(widget: DashboardWidget, value: ComponentFilterValue | undefined) {
  if (!widget.filtersEnabled || !value) return [];
  const allowed = new Set(widget.filterFields ?? []);
  return Object.entries(value.selections)
    .filter(([field, values]) => field !== "date" && allowed.has(field as DashboardComponentFilterField) && values.length > 0)
    .map(([field, values]) => ({ field, kind: "in" as const, value: values.join(SOH) }));
}
/** 下钻路径:每层记录"用哪个维度、选了哪个值"。层级 = 路径长度。 */
export type DrillPath = { dimension: string; value: string }[];
export type DrillPathMap = Record<string, DrillPath>; // key = widgetId
const DAY_MS = 86_400_000;
const parseDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1)); };
const fmtDay = utcDay;  // 上面全程 Date.UTC 造日期,UTC 就是它唯一的含义

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
/** 整自然月选择(1 号 → 当月最后一天)。 */
const isWholeMonth = (s: Date, e: Date) =>
  s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth()
  && s.getUTCDate() === 1 && e.getUTCDate() === lastDay(e.getUTCFullYear(), e.getUTCMonth());
/** 整自然年选择(1/1 → 12/31)。 */
const isWholeYear = (s: Date, e: Date) =>
  s.getUTCFullYear() === e.getUTCFullYear()
  && s.getUTCMonth() === 0 && s.getUTCDate() === 1 && e.getUTCMonth() === 11 && e.getUTCDate() === 31;
/** 前移 n 年;2/29 这类目标年不存在的日期钳到当月最后一天(否则会溢出到 3/1)。 */
const shiftYears = (dt: Date, n: number) => {
  const year = dt.getUTCFullYear() + n;
  const month = dt.getUTCMonth();
  return new Date(Date.UTC(year, month, Math.min(dt.getUTCDate(), lastDay(year, month))));
};

/**
 * 把日期范围平移到对比周期:
 * - period(环比):选的是整月/整年时按「上一个自然月/自然年」对齐(符合直觉);
 *   其它区间退回紧邻的等长窗口 —— end 落在原 start 前一天。
 * - year(同比):原窗口整体前移一年(闰日钳到 2/28)。
 */
export function shiftScope(scope: QueryScope, kind: "period" | "year"): QueryScope {
  const start = parseDay(scope.start);
  const end = parseDay(scope.end);
  if (kind === "year") {
    return { ...scope, start: fmtDay(shiftYears(start, -1)), end: fmtDay(shiftYears(end, -1)) };
  }
  // 整月:2026-03 的环比应是 2026-02 整月,而不是「往前推 31 天」倒灌进 1 月。
  if (isWholeMonth(start, end)) {
    const year = start.getUTCMonth() === 0 ? start.getUTCFullYear() - 1 : start.getUTCFullYear();
    const month = start.getUTCMonth() === 0 ? 11 : start.getUTCMonth() - 1;
    return { ...scope, start: fmtDay(new Date(Date.UTC(year, month, 1))), end: fmtDay(new Date(Date.UTC(year, month, lastDay(year, month)))) };
  }
  if (isWholeYear(start, end)) {
    const year = start.getUTCFullYear() - 1;
    return { ...scope, start: `${year}-01-01`, end: `${year}-12-31` };
  }
  const lenDays = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  const newEnd = new Date(start.getTime() - DAY_MS);
  const newStart = new Date(newEnd.getTime() - lenDays * DAY_MS);
  return { ...scope, start: fmtDay(newStart), end: fmtDay(newEnd) };
}


export interface WidgetRead {
  id: string;
  key: string;
  dataset: DashboardDataset;
  rows: number;
  filters: ReturnType<typeof activeDashboardFilters>;
  compare: boolean;
  dateLimit?: DateWindow;
}

/** Each card has one effective scope, including imported cards sharing a dataset.
 * Layout and presentation must never change the identity of a read. */
export function planWidgetReads(
  document: DashboardDocument, values: DashboardFilterValues, drill: DashboardDrillFilter | undefined,
  components: ComponentFilterValueMap, paths: DrillPathMap, preview: boolean,
): WidgetRead[] {
  const hidden = new Set(document.widgets.filter(w => !w.visible).map(w => w.id));
  const plans: WidgetRead[] = [];
  for (const widget of document.widgets) {
    if (isStaticWidget(widget.type) || (preview && (!widget.visible || (widget.parentId && hidden.has(widget.parentId))))) continue;
    const source = datasetOf(widget, document.datasets);
    if (!source || !datasetReady(source)) continue;
    const local = widget.filtersEnabled ? components[widget.id] : undefined;
    const hasDate = local && dateFilterFieldsOf(widget, source).length > 0;
    let dataset = hasDate ? componentQueryDataset(source, local) : source;
    const dims = widget.options.chart?.drillDimensions ?? [];
    const path = (paths[widget.id] ?? []).slice(0, dims.length);
    if (path.length) dataset = { ...dataset, groupBy: [dims[path.length - 1]] };
    const filters = [
      ...activeDashboardFilters(source, document.filters, values, drill),
      ...componentQueryFilters(widget, local),
      ...path.map(p => ({ field: p.dimension, kind: "select" as const, value: p.value })),
    ];
    const rows = widget.type === "table" ? TABLE_ROWS : CHART_ROWS;
    const compare = widget.type === "kpi" && Boolean(widget.options.kpi?.showComparison);
    const dateLimit = compare ? intersectDates(document.metricScope, widget.options.lockedScope) : undefined;
    const key = JSON.stringify([dataset.connectionId, dataset.database, dataset.sql, dataset.metricIds,
      dataset.groupBy, dataset.metricScope, dataset.compiledFrom?.dataset.updatedAt, filters, rows, compare, dateLimit]);
    plans.push({ id: widget.id, key, dataset, rows, filters, compare, dateLimit });
  }
  return plans;
}

/** A partial or out-of-bounds prior period is not a valid comparison. */
export function comparisonDataset(dataset: DashboardDataset, kind: "period" | "year", limit?: DateWindow) {
  const base = datasetDates(dataset);
  if (emptyDates(base) || (!base && dataset.compiledFrom)) return undefined;
  const shifted = shiftScope(base ?? defaultMetricScope(), kind);
  if (limit && (shifted.start < limit.start || shifted.end > limit.end)) return undefined;
  return { ...dataset, metricScope: shifted };
}
