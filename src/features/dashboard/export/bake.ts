import { comparisonDataset, componentQueryDataset, componentQueryFilters, type ComponentFilterValueMap, type ComponentFilterValue, type DrillPath, type DrillPathMap } from "../widgetPlan";
import { activeDashboardFilters, type DashboardFilterValues } from "../filtering";
import { planOfflineFilters, type FilterPlan } from "./filterPlan";
import { datasetDates, intersectDates, unavailableScope } from "../dateWindow";
import type { Metric } from "../../metrics/metricsStore";
import { executeDataset } from "../query";
import type { Cell } from "../../../types";
import { dateFilterFieldsOf } from "../componentFilterFields";
import { isTimeField } from "../../datasets/domain";
import {
  isStaticWidget,
  type DashboardDataset,
  type DashboardDocument,
  type DashboardMetricAggregation,
  type DashboardMetricDefinition,
  type DashboardWidget,
} from "../domain";
import { datasetOf } from "../resolveDatasets";

/** 离线导出:行数硬顶(Rust 端天花板一致)。锁定范围内的明细一次性烘进 HTML。 */
export const EXPORT_ROW_CAP = 200_000;
/** 软提示阈值:单张烘焙表超过它就提醒作者收紧该组件的锁定范围。 */
const SOFT_ROW_WARN = 50_000;

/** 一张烘焙好的结果表(QueryResult 去掉类型元信息,只留列名 + 行,便于 JSON 内嵌)。 */
export interface BakedTable {
  columns: string[];
  rows: Cell[][];
  /** 命中行数上限、数据被截断。 */
  capped?: boolean;
}

/** 内嵌到 HTML 的指标定义(已并入看板级别名/精度/单位覆盖),运行时按 field 名对每张表定位列。 */
export interface BakedMetricDef {
  key: string;
  field: string;
  name: string;
  aggregation: DashboardMetricAggregation;
  unit: string;
  decimals: number;
  direction: "neutral" | "higher" | "lower";
  dateScoped?: boolean;
}

export interface BakedWidget {
  /** 组件配置原样内嵌(运行时直接读 options.* / bindings.*,与在线渲染保持一致)。 */
  widget: DashboardWidget;
  metrics: { primary: BakedMetricDef[]; secondary: BakedMetricDef[] };
  /** 维度字段 → 中文显示名,导出页的表格列头用它替代英文字段名。 */
  dimensionLabels?: Record<string, string>;
  /* 哪些筛选字段该用日期区间控件。判定在这儿做,用的是跟看板同一个 isTimeField
     (它看得到数据库给的列类型,比在浏览器端猜名字准)—— 两边同一条规则,
     不会出现「软件里是日历、导出的页面里是一串日期的下拉」这种事。 */
  dateFilterFields?: string[];
  filterPlan?: FilterPlan;
  dayField?: string;
  fixedView?: boolean;
  initial?: ComponentFilterValue;
  path?: DrillPath;
  range?: { start: string; end: string };
  notice?: string;
  /* 哪些字段是时间。判定用跟看板同一个 isTimeField(它看得到数据库给的列类型),
     在这儿定好写进文件 —— 渲染端原来是拿字段名做正则猜的(写死了「日期/周/月/年」
     这些词),换个公司换套命名就全不认识了。 */
  timeFields?: string[];
  /** 下钻维度链(bar/pie);为空表示不下钻。 */
  drillDimensions: string[];
  data: {
    base?: BakedTable; // 非下钻:按分析维度 + 图例维度分组一次
    levels?: BakedTable[]; // 下钻:第 L 层 = GROUP BY drillDimensions[0..L],含所有路径
    comparison?: { period?: BakedTable; year?: BakedTable }; // KPI 同环比:平移周期
  };
  /** 该组件无法烘焙时的友好说明(非语义指标 / 取数报错)。 */
  note?: string;
}

export interface BakedDashboard {
  title: string;
  description: string;
  generatedAt: string;
  scope?: { start: string; end: string };
  filters?: DashboardDocument["filters"];
  widgets: BakedWidget[];
}

export interface ExportView {
  values?: DashboardFilterValues;
  drill?: import("../domain").DashboardDrillFilter;
  components?: ComponentFilterValueMap;
  paths?: DrillPathMap;
}

/**
 * 组件的主指标。
 *
 * 绑指标中心的走 ids;绑数据集度量的没有 id,得按字段现造一份 —— 跟在线的
 * resolveWidgetMetrics 是同一套(key 是 "field:<字段名>",汇总方式取用户选的那个)。
 * 原来这里只认 ids,于是数据集模型的图导出来 metrics 是空的,离线页面上一片空白。
 */
function primaryDefs(widget: DashboardWidget, defs: DashboardMetricDefinition[], labels?: Record<string, string>): BakedMetricDef[] {
  const byId = resolveDefs(widget, widget.bindings.metricIds, defs);
  if (byId.length) return byId;
  const aggregations = widget.bindings.aggregations ?? {};
  return (widget.bindings.measures ?? []).map((field) => {
    const p = widget.options.metrics[field];
    return {
      key: `field:${field}`,
      field,
      name: p?.alias?.trim() || labels?.[field] || field,
      aggregation: (aggregations[field] ?? "sum") as DashboardMetricAggregation,
      unit: p?.unit ?? "",
      decimals: p?.decimals ?? widget.options.decimals,
      direction: p?.direction ?? "neutral",
    };
  });
}

function resolveDefs(widget: DashboardWidget, ids: string[], defs: DashboardMetricDefinition[]): BakedMetricDef[] {
  return ids
    .map((id) => defs.find((m) => m.id === id && m.datasetId === widget.datasetId))
    .filter((m): m is DashboardMetricDefinition => !!m)
    .map((m) => {
      const p = widget.options.metrics[m.id];
      return {
        key: m.id,
        field: m.field,
        name: p?.alias?.trim() || m.name,
        aggregation: m.aggregation,
        unit: p?.unit ?? m.unit,
        decimals: p?.decimals ?? m.decimals,
        direction: p?.direction ?? m.direction,
        dateScoped: m.dateScoped,
      };
    });
}

/**
 * 可合并的指标按筛选粒度取数，网页从同一份数据生成各层结果。
 * 其余组件保留数据库按原维度与逐层下钻维度聚合的结果。
 */
export async function bakeDashboard(
  document: DashboardDocument,
  centralMetrics: Metric[],
  translateError: Parameters<typeof executeDataset>[1],
  view: ExportView = {},
): Promise<{ baked: BakedDashboard; warnings: string[] }> {
  const warnings: string[] = [];

  const warnRows = (title: string, table: BakedTable, suffix = "") => {
    if (table.capped) warnings.push(`「${title}」${suffix}数据达到 ${EXPORT_ROW_CAP} 行上限,已截断 —— 请收紧该组件的锁定范围`);
    else if (table.rows.length >= SOFT_ROW_WARN) warnings.push(`「${title}」${suffix}约 ${table.rows.length} 行,文件会偏大 —— 可考虑收紧锁定范围`);
  };

  const widgets: BakedWidget[] = [];
  const visible = new Set(document.widgets.filter(w => w.visible).map(w => w.id));
  for (const widget of document.widgets) {
    // Preserve layout for re-import without leaking a hidden card's query results.
    if (isStaticWidget(widget.type) || !widget.visible || (widget.parentId && !visible.has(widget.parentId))) {
      widgets.push({ widget, metrics: { primary: [], secondary: [] }, drillDimensions: [], data: {} });
      continue;
    }
    /* 数据集组件编译后按组件 id 存放(同一数据集不同维度是不同查询);指标看板仍按
       组件的 datasetId 找自己的语义数据集。 */
    const ds = datasetOf(widget, document.datasets);
    const primary = primaryDefs(widget, document.metrics, ds?.dimensionLabels);
    const secondaryRaw = resolveDefs(widget, widget.bindings.secondaryMetricIds, document.metrics);
    const secondary = secondaryRaw.filter((s) => !primary.some((p) => p.key === s.key));
    if (!ds) {
      widgets.push({ widget, metrics: { primary, secondary }, drillDimensions: [], data: {}, note: "此组件还没选数据集,无数据可导出" });
      continue;
    }
    if (ds.metricIds && primary.length === 0) {
      widgets.push({ widget, metrics: { primary, secondary }, dimensionLabels: ds.dimensionLabels, drillDimensions: [], data: {}, note: "此组件未绑定指标中心指标,暂不支持离线导出" });
      continue;
    }

    const filters = activeDashboardFilters(ds, document.filters ?? [], view.values ?? {}, view.drill);
    const run = async (source: DashboardDataset): Promise<BakedTable> => {
      const res = await executeDataset(source, translateError, EXPORT_ROW_CAP, filters, undefined, centralMetrics);
      return { columns: res.columns.map(c => c.name), rows: res.rows, capped: !!res.truncated || res.rows.length >= EXPORT_ROW_CAP };
    };
    const drillDimensions = widget.type === "bar" || widget.type === "pie" || widget.type === "funnel"
      ? (widget.options.chart?.drillDimensions ?? [])
      : [];
    const data: BakedWidget["data"] = {};
    let note: string | undefined;
    let notice: string | undefined;
    let filterPlan: FilterPlan | undefined;
    const dates = dateFilterFieldsOf(widget, ds);
    const local = widget.filtersEnabled ? view.components?.[widget.id] : undefined;
    const range = datasetDates(ds);
    let fixedView = false;
    let dayField: string | undefined;
    try {
      const planned = planOfflineFilters(widget, ds, drillDimensions);
      if (planned && "plan" in planned) {
        const table = await run(planned.dataset);
        if (table.capped) {
          notice = "筛选明细超出上限，仅显示汇总。请缩小取数范围后重新导出";
        } else {
          data.base = table;
          filterPlan = planned.plan;
          warnRows(widget.title, table);
        }
      } else if (planned) {
        notice = planned.reason + "，仅支持按现有分组筛选";
      }
      if (!data.base) {
        // For a non-mergeable metric keep the current view correct. Never
        // silently drop an active selection just because no slice was available.
        const localFilters = componentQueryFilters(widget, local);
        const constrained = dates.length ? componentQueryDataset(ds, local) : ds;
        fixedView = !!(localFilters.length || constrained !== ds);
        if (fixedView) {
          filters.push(...localFilters);
          notice = "已按导出时的组件筛选固定数据" + (notice ? " · " + notice.split("，")[0] : "");
        }
        data.base = await run(constrained);
        const q = ds.compiledFrom?.query;
        const axis = q?.dateField ?? q?.dateRange?.field;
        if (axis && data.base.columns.includes(axis) && ["raw", "day"].includes(q?.grains?.[axis] ?? "raw")) dayField = axis;
        warnRows(widget.title, data.base);
        if (drillDimensions.length && !unavailableScope(ds)) {
          const baseDims = widget.bindings.dimensions?.length
            ? widget.bindings.dimensions : widget.bindings.dimension ? [widget.bindings.dimension] : [];
          data.levels = [];
          for (let i = 0; i < drillDimensions.length; i++) {
            const groupBy = [...new Set([...baseDims, ...drillDimensions.slice(0, i + 1)])];
            // Top N is per parent, never a global limit across all drill paths.
            const from = ds.compiledFrom;
            const compiledFrom = from && { ...from, query: { ...from.query, topN: 0 } };
            const level = await run({ ...constrained, groupBy, compiledFrom });
            warnRows(widget.title, level, "下钻");
            data.levels.push(level);
          }
        }
        const absent = widget.filtersEnabled && widget.filterFields?.some(name => !data.base?.columns.includes(name));
        if (!notice && absent && data.base.rows.length) notice = "快照缺少部分筛选列，仅显示可用条件";
      }
      if (data.base.capped || data.levels?.some(t => t.capped)) notice = "数据已截断，请缩小取数范围后重新导出";
      if (notice) warnings.push("「" + widget.title + "」" + notice);
      if (!fixedView && widget.type === "kpi" && widget.options.kpi?.showComparison) {
        const limit = intersectDates(document.metricScope, widget.options.lockedScope);
        const compare = (kind: "period" | "year") => {
          const prior = comparisonDataset(ds, kind, limit);
          return prior ? run(prior).catch(() => undefined) : undefined;
        };
        const [period, year] = await Promise.all([compare("period"), compare("year")]);
        data.comparison = { period, year };
      }
    } catch (error) {
      // A database message may include the full query or local paths. It belongs
      // in the author's feedback only, never inside a shared HTML file.
      warnings.push("「" + widget.title + "」取数失败 " + String(error));
      note = "导出时未能取得数据，请检查数据源后重新导出";
    }
    widgets.push({
      widget, metrics: { primary, secondary }, dimensionLabels: ds.dimensionLabels,
      dateFilterFields: dates, filterPlan, notice, dayField, fixedView,
      initial: fixedView ? undefined : local,
      path: view.paths?.[widget.id]?.slice(0, drillDimensions.length),
      range: range && { start: range.start, end: range.end },
      timeFields: (ds.fields ?? []).filter((f) => isTimeField({ name: f.name, type: f.typeName })).map((f) => f.name),
      drillDimensions, data, note,
    });
  }

  return {
    baked: {
      title: document.title || "未命名看板",
      description: document.description || "",
      generatedAt: new Date().toISOString(),
      scope: intersectDates(document.metricScope),
      filters: (document.filters ?? []).map(f => ({ ...f, defaultValue: view.values?.[f.id] ?? f.defaultValue })),
      widgets,
    },
    warnings,
  };
}
