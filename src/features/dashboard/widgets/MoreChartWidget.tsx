import { usePreferences } from "../../../store/preferences";
import { useEffect, useRef } from "react";
import ReactECharts from "echarts-for-react";
import type { QueryResult } from "../../../types";
import { useApp } from "../../../store/appStore";
import { registerChartExporter } from "../chartExport";
import { DEFAULT_DASHBOARD_PALETTE, type DashboardWidget } from "../domain";
import type { ResolvedDashboardMetric } from "../metrics";
import { moreCharts, type MoreChartInput, type MoreEchartType } from "../moreCharts";
import { aggregate, scaledText } from "./metricUtils";

/** 把查询结果整理成 moreCharts 要的样子 —— 列下标、取值、格式化、主题色。排行榜也用它。 */
export function moreChartInput(widget: DashboardWidget, result: QueryResult, metrics: ResolvedDashboardMetric[], staticRender?: boolean): MoreChartInput {
  const col = (name?: string) => (name ? result.columns.findIndex((c) => c.name === name) : -1);
  const dimNames = widget.bindings.dimensions?.length ? widget.bindings.dimensions : widget.bindings.dimension ? [widget.bindings.dimension] : [];
  const co = widget.options.chart ?? {};
  const style = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    rows: result.rows,
    dims: dimNames.map(col).filter((i) => i >= 0),
    series: col(widget.bindings.seriesDimension),
    measures: metrics.map((m) => ({ name: m.name })),
    agg: (rows, i) => aggregate(rows, metrics[i]),
    fmt: (i, value) => scaledText(value, metrics[i].decimals, metrics[i].unit, widget.options.numberFormat, co.grouping),
    palette: co.palette?.length ? co.palette : [...DEFAULT_DASHBOARD_PALETTE],
    colorOf: (name) => co.dimensionColors?.[name],
    theme: { muted: v("--text-3", "#8b96a8"), border: v("--border", "rgba(140,150,170,.2)"), surface: v("--surface", "#ffffff"), text: v("--text", "#1f2329"), accent: v("--accent", "#4d8dff") },
    opts: widget.options as unknown as MoreChartInput["opts"],
    animation: !staticRender,
  };
}

/** 散点 / 雷达 / 热力 / 矩形树 / 瀑布。配置在 moreCharts.runtime.js,导出的网页用同一份。 */
export default function MoreChartWidget({ widget, result, metrics, staticRender }: {
  widget: DashboardWidget & { type: MoreEchartType };
  result: QueryResult;
  metrics: ResolvedDashboardMetric[];
  staticRender?: boolean;
}) {
  const theme = useApp((s) => s.theme);
  const fontDelta = usePreferences(s => s.dataSize - 13);
  const reduceMotion = usePreferences(s => s.reduceMotion);
  const chartRef = useRef<ReactECharts>(null);
  useEffect(() => registerChartExporter(widget.id, () => {
    const inst = chartRef.current?.getEchartsInstance();
    if (!inst) return;
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#ffffff";
    const a = document.createElement("a");
    a.href = inst.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: bg });
    a.download = `${widget.title || widget.type}.png`;
    a.click();
  }), [widget.id, widget.title, widget.type]);

  void theme; // 换主题时重读 CSS 变量
  const input = moreChartInput(widget, result, metrics, staticRender || reduceMotion);
  const option = moreCharts()[widget.type]({ ...input, fontDelta });
  if (option.empty) return <div className="dash-widget-state">{option.empty}</div>;
  return <ReactECharts ref={chartRef} option={option} notMerge lazyUpdate style={{ width: "100%", height: "100%" }} />;
}
