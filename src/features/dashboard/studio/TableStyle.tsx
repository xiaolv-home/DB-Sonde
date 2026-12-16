import type { Dataset } from "../../datasets/domain";
import { Num, Row, Section, Seg, Sel, Toggle } from "../../../components/StudioKit";
import type { DashboardTableOptions, DashboardWidget } from "../domain";
import { tableLayout } from "../tableLayout";
import { dimsOf, fieldLabel } from "./smart";

interface Props {
  widget: DashboardWidget;
  dataset?: Dataset;
  options: DashboardTableOptions;
  onChange: (patch: Partial<DashboardTableOptions>) => void;
}

export default function TableStyle({ widget, dataset, options: to, onChange: table }: Props) {
  const spacing = tableLayout.spacing(to);
  const custom = Object.keys(to.columnWidths ?? {}).length;
  return (
    <>
      <Section id="table-display" title="表格">
        <Toggle checked={to.freezeHeader !== false} onChange={(v) => table({ freezeHeader: v })} label="冻结表头" />
        <Toggle checked={to.freezeDimensions !== false} onChange={(v) => table({ freezeDimensions: v })} label="冻结维度列" />
        <Toggle checked={to.stripe !== false} onChange={(v) => table({ stripe: v })} label="斑马纹" />
        <Row label="密度"><Seg size="sm" value={to.density ?? "normal"} onChange={(density) => table({ density, rowHeight: undefined, headerHeight: undefined, cellPadding: undefined })} options={[{ value: "compact", label: "紧凑" }, { value: "normal", label: "标准" }, { value: "relaxed", label: "宽松" }]} /></Row>
        <Row label="每页"><Seg size="sm" value={to.pageSize ?? 20} onChange={(v) => table({ pageSize: v })} options={[10, 20, 50, 100].map((n) => ({ value: n, label: String(n) }))} /></Row>
        <Row label="表头">
          <Seg size="sm" value={to.headerAlign ?? "left"} onChange={(v) => table({ headerAlign: v })} options={[{ value: "left", label: "左" }, { value: "center", label: "中" }, { value: "right", label: "右" }]} />
          <Num value={to.headerFontSize ?? 12} min={9} max={20} onChange={(v) => table({ headerFontSize: v })} suffix="号" />
        </Row>
      </Section>
      <Section id="table-spacing" title="行高与列宽" aside={`行高 ${spacing.rowHeight} px`}>
        <SizeInput label="表头行高" value={spacing.headerHeight} onCommit={(headerHeight) => table({ headerHeight })} />
        <SizeInput label="数据行高" value={spacing.rowHeight} onCommit={(rowHeight) => table({ rowHeight })} />
        <SizeInput label="维度列宽" min={40} max={800} value={spacing.dimensionWidth} onCommit={(dimensionWidth) => table({ dimensionWidth })} />
        <SizeInput label="数值列宽" min={40} max={800} value={spacing.metricWidth} onCommit={(metricWidth) => table({ metricWidth })} />
        <SizeInput label="左右留白" min={0} max={32} value={spacing.cellPadding} onCommit={(cellPadding) => table({ cellPadding })} />
        <small className="st-hint">拖动表头右边缘调整单列，拖动行下边缘调整行高。</small>
        {custom > 0 && <button type="button" className="st-link" onClick={() => table({ columnWidths: undefined })}>
          清除单列宽度（{custom}）
        </button>}
        <button type="button" className="st-link" onClick={() => table({
          headerHeight: undefined, rowHeight: undefined, dimensionWidth: undefined, metricWidth: undefined,
          cellPadding: undefined, columnWidths: undefined, density: undefined,
        })}>恢复默认尺寸</button>
      </Section>
      <Section id="table-totals" title="合计与合并" defaultOpen={false}>
        <Toggle checked={to.columnTotal ?? false} onChange={(v) => table({ columnTotal: v })} label="底部合计行" />
        <Toggle checked={to.rowTotal ?? false} onChange={(v) => table({ rowTotal: v })} label="右侧合计列" hint="交叉表用" />
        <Row label="小计">
          <Sel value={to.subtotalDimension ?? ""} onChange={(v) => table({ subtotalDimension: v || undefined })}
            options={[{ value: "", label: "不小计" }, ...dimsOf(widget).map((d) => ({ value: d, label: `按 ${fieldLabel(dataset, d)}` }))]} />
        </Row>
        <Toggle checked={to.mergeDimensions ?? false} onChange={(v) => table({ mergeDimensions: v })} label="合并相同的维度格" />
      </Section>
    </>
  );
}

/** 数字输入允许中间空值，回车或失焦才提交，避免每个数字都重排整张透视表。 */
function SizeInput({ label, value, min = 20, max = 100, onCommit }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}) {
  return (
    <Row label={label}>
      <span className="st-num">
        <input key={value} type="number" aria-label={label} min={min} max={max} defaultValue={value}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.value = String(value);
            if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
          }}
          onBlur={({ currentTarget: field }) => {
            const next = field.value ? Math.min(max, Math.max(min, Math.round(field.valueAsNumber))) : value;
            field.value = String(next);
            if (next !== value) onCommit(next);
          }} />
        <em>px</em>
      </span>
    </Row>
  );
}
