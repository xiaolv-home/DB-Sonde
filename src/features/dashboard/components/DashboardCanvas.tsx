import type { TableLayoutChange } from "../tableLayout";
import { appearanceBackground, cardReadability, readableColor } from "../cardReadability";
import { useEffect, useState } from "react";
import { useCanvasGesture } from "./useCanvasGesture";
import type { LayoutEdit } from "../studio/arrange";
import { Copy, Download, Eye, EyeOff, GripHorizontal, Expand, Maximize2, Minimize, Plus, Sparkles, Trash2 } from "lucide-react";
import { useI18n } from "../../../hooks/useI18n";
import type {
  DashboardDrillFilter,
  DashboardDataset,
  DashboardMetricDefinition,
  DashboardRuntimeData,
  DashboardWidget,
  DashboardWidgetType,
} from "../domain";
import { datasetOf } from "../resolveDatasets";
import { LEAF_WIDGET_TYPES } from "../domain";
import type { ComponentFilterValue, ComponentFilterValueMap, DrillPathMap } from "../useDashboardRuntime";
import { exportChartPng } from "../chartExport";
import WidgetRenderer from "./WidgetRenderer";
import ComponentFilterBar from "./ComponentFilterBar";
import "../presets.css";

interface Props {
  onTableChange?: TableLayoutChange;
  /** Skip ECharts entrance animations, including on refresh and resize. */
  staticRender?: boolean;
  previewTabs?: Record<string, string>;
  /** widgetId → AI 建它的理由。人工建的看板为空。 */
  widgetReasons?: Record<string, string>;
  widgets: DashboardWidget[];
  datasets: DashboardDataset[];
  metrics: DashboardMetricDefinition[];
  runtime: Record<string, DashboardRuntimeData>;
  componentFilterValues: ComponentFilterValueMap;
  onComponentFiltersChange: (widgetId: string, value: ComponentFilterValue) => void;
  selection?: string[];
  expanded?: string;
  onExpand?: (id?: string) => void;
  retry?: (id: string) => void;
  preview: boolean;
  onSelect: (id: string, additive?: boolean) => void;
  onSelection: (ids: string[]) => void;
  onLayout: (ids: string[], delta: LayoutEdit) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onToggle: (id: string) => void;
  onAddChild: (parentId: string, tabId: string, type: DashboardWidgetType) => void;
  onDrill: (filter: DashboardDrillFilter) => void;
  drillPaths: DrillPathMap;
  onDrillDown: (widgetId: string, value: string) => void;
  onDrillTo: (widgetId: string, level: number) => void;
}

export default function DashboardCanvas({
  widgetReasons,
  previewTabs,
  staticRender,
  widgets,
  datasets,
  metrics,
  runtime,
  componentFilterValues,
  onComponentFiltersChange,
  selection = [],
  expanded,
  onExpand,
  retry,
  preview,
  onSelect,
  onSelection,
  onLayout,
  onTableChange,
  onDelete,
  onDuplicate,
  onToggle,
  onAddChild,
  onDrill,
  drillPaths,
  onDrillDown,
  onDrillTo,
}: Props) {
  const { t } = useI18n();
  const [activeTabs, setActiveTabs] = useState<Record<string, string>>({});
  const reading = preview || Boolean(expanded);
  const begin = useCanvasGesture({ widgets, selected: selection, preview: reading, select: onSelection, toggle: onSelect, commit: onLayout });
  const selected = new Set(reading ? [] : selection);
  const child = selection.length ? widgets.find(w => w.id === selection[0] && w.parentId) : undefined;
  const parentId = child?.parentId;
  const tabId = child?.tabId;
  useEffect(() => {
    if (!preview && parentId && tabId) {
      setActiveTabs(tabs => tabs[parentId] === tabId ? tabs : { ...tabs, [parentId]: tabId });
    }
  }, [parentId, tabId, preview]);
  const renderWidget = (widget: DashboardWidget) => (
    <WidgetRenderer staticRender={staticRender} widget={widget} runtime={runtime[widget.id] ?? runtime[widget.datasetId]}
      metrics={metrics} dimensionLabels={datasetOf(widget, datasets)?.dimensionLabels} onDrill={onDrill}
      drillPath={drillPaths[widget.id]} onDrillDown={onDrillDown}
      onDrillTo={onDrillTo} retry={retry} onTableChange={reading || widget.type !== "table" ? undefined : onTableChange} />
  );

  const actions = (widget: DashboardWidget) => (
    <span className="st-card-actions">
      {onExpand && !widget.parentId && (
        <button className="icon-btn st-expand" title={expanded ? "还原画布 (Esc)" : "放大查看"}
          onClick={() => onExpand(expanded ? undefined : widget.id)}>
          {expanded ? <Minimize size={13} /> : <Expand size={13} />}
        </button>
      )}
      {!reading && <>
        {(widget.type === "line" || widget.type === "bar" || widget.type === "pie" || widget.type === "funnel" || widget.type === "gauge") && (
          <button className="icon-btn" title="导出 PNG" onClick={(event) => { event.stopPropagation(); exportChartPng(widget.id); }}><Download size={12} /></button>
        )}
        <button className="icon-btn" title={t("dashboard.duplicateWidget")} onClick={(event) => { event.stopPropagation(); onDuplicate(widget.id); }}><Copy size={12} /></button>
        <button className="icon-btn" title={widget.visible ? t("dashboard.hideWidget") : t("dashboard.showWidget")} onClick={(event) => { event.stopPropagation(); onToggle(widget.id); }}>{widget.visible ? <EyeOff size={12} /> : <Eye size={12} />}</button>
        <button className="icon-btn" title={t("dashboard.deleteWidget")} onClick={(event) => { event.stopPropagation(); onDelete(widget.id); }}><Trash2 size={12} /></button>
      </>}
    </span>
  );

  const renderContainer = (widget: DashboardWidget) => {
    const firstTab = widget.tabs[0]?.id ?? "";
    const focusedChild = widgets.find(item => item.parentId === widget.id && selected.has(item.id));
    const requestedTab = previewTabs?.[widget.id] ?? focusedChild?.tabId ?? activeTabs[widget.id];
    const activeTab = widget.tabs.some((tab) => tab.id === requestedTab) ? requestedTab : firstTab;
    const children = widgets.filter((item) => item.parentId === widget.id && item.tabId === activeTab && (!preview || item.visible));
    const cont = widget.options.container ?? {};
    return (
      <div className={`dash-tab-container ${cont.tabPosition === "left" ? "tabs-left" : ""}`}>
        <div className="dash-tab-bar" hidden={cont.showTabBar === false && preview}>
          {widget.tabs.map((tab) => <button key={tab.id} className={tab.id === activeTab ? "on" : ""} onClick={(event) => { event.stopPropagation(); if (!reading) onSelect(widget.id); setActiveTabs((current) => ({ ...current, [widget.id]: tab.id })); }}>{tab.label}</button>)}
          {!reading && activeTab && (
            <label className="dash-tab-add"><Plus size={12} /><span>{t("dashboard.addToTab")}</span>
              <select value="" onChange={(event) => { const type = event.target.value as DashboardWidgetType; if (type) onAddChild(widget.id, activeTab, type); }}>
                <option value="">+</option>
                {LEAF_WIDGET_TYPES.map((type) => <option value={type} key={type}>{t(`dashboard.widget.${type}`)}</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="dash-tab-content">{children.length ? <div className="dash-tab-grid" onPointerDown={e => begin(e)}>{children.map(renderCard)}</div> : <div className="dash-tab-empty">{t("dashboard.tabEmpty")}</div>}</div>
      </div>
    );
  };

  const renderCard = (widget: DashboardWidget) => {
    const ap = widget.options.appearance ?? {};
    // 预设提供默认值；用户或设计模型明确指定的单卡样式优先。
    const preset = ap.visualPreset && ap.visualPreset !== "none" ? ap.visualPreset : undefined;
    return (
    <article
      key={widget.id}
      data-widget-id={widget.id}
      data-visual-preset={preset ?? "none"}
      className={["dash-widget", expanded === widget.id && "st-expanded", widget.parentId && "dash-child-widget", selected.has(widget.id) && "selected",
        !widget.visible && "hidden-widget"].filter(Boolean).join(" ")}
      style={{
        gridColumn: `${widget.x + 1} / span ${widget.w}`,
        gridRow: `${widget.y + 1} / span ${widget.h}`,
        background: ap.background || undefined,
        color: ap.textColor || undefined,
        borderColor: ap.borderColor || undefined,
        borderWidth: ap.borderWidth != null ? ap.borderWidth : undefined,
        borderStyle: ap.borderWidth != null ? "solid" : undefined,
        borderRadius: ap.radius != null ? ap.radius : undefined,
        boxShadow: ap.shadow ? "0 10px 30px rgba(0,0,0,.30)" : ap.shadow === false ? "none" : undefined,
        ...cardReadability(ap),
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (reading || event.button !== 0 || (event.target as HTMLElement).closest("button, input, select, textarea, a, .dash-widget-header")) return;
        onSelect(widget.id, event.shiftKey || event.metaKey || event.ctrlKey);
      }}
    >
      <header className={`dash-widget-header ${ap.titleAlign === "center" ? "title-center" : ""}`} onPointerDown={(event) => begin(event, widget)} hidden={ap.hideTitle && preview}>
        {!reading && <GripHorizontal size={13} />}
        <strong title={widget.title} style={{ color: readableColor(ap.titleColor, appearanceBackground(ap)) || undefined, fontSize: ap.titleSize || undefined, textAlign: ap.titleAlign || undefined, flex: ap.titleAlign ? 1 : undefined }}>{widget.title}</strong>
        {widgetReasons?.[widget.id] && (
          <span className="dash-why" title={`AI 为什么建这个图:\n${widgetReasons[widget.id]}`}><Sparkles size={11} /></span>
        )}
        <span className="toolbar-spacer" />{actions(widget)}
      </header>
      {widget.subtitle && <div className="dash-widget-sub">{widget.subtitle}</div>}
      {widget.filtersEnabled && widget.type !== "container" && <ComponentFilterBar widget={widget} widgets={widgets} runtime={runtime} result={runtime[widget.id]?.result} dataset={datasetOf(widget, datasets)} value={componentFilterValues[widget.id]} onChange={(value) => onComponentFiltersChange(widget.id, value)} />}
      <div className="dash-widget-body" style={{ padding: ap.padding != null ? ap.padding : undefined }}>{widget.type === "container" ? renderContainer(widget) : renderWidget(widget)}</div>
      {widget.footnote && <div className="dash-widget-foot">{widget.footnote}</div>}
      {!reading && !(selection.length > 1 && selected.has(widget.id)) && <button className="dash-resize" aria-label={t("dashboard.resizeWidget")} onPointerDown={(event) => begin(event, widget, true)}><Maximize2 size={11} /></button>}
    </article>
    );
  };
  const topLevel = widgets.filter((widget) => !widget.parentId && (!preview || widget.visible));
  return (
    <div className={`dash-canvas ${reading ? "preview" : ""}`} onPointerDown={e => begin(e)}>
      {topLevel.length === 0 && <div className="dash-canvas-empty">{t("dashboard.canvasEmpty")}</div>}
      {topLevel.map(renderCard)}
    </div>
  );
}
