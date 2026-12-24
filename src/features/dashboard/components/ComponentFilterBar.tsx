import { useMemo } from "react";
import type { QueryResult } from "../../../types";
import { dashboardChoices, immediateChoices } from "../fieldOptions";
import { X } from "lucide-react";
import { datasetDates, emptyDates, viewerDates } from "../dateWindow";
import type { DashboardDataset, DashboardWidget, DashboardRuntimeData } from "../domain";
import type { ComponentFilterValue } from "../useDashboardRuntime";
import { useFieldValues, useFilterPreload } from "../useFieldValues";
import { useI18n } from "../../../hooks/useI18n";
import V1MultiSelect from "./V1MultiSelect";
import DateRangePicker from "./DateRangePicker";
import { dateFilterFieldsOf } from "../componentFilterFields";

/* 字段的显示名跟着数据集走(建数据集的人改过的名字),数据集没给就用字段名本身。
   "date" 是保留名,它渲染成日期区间。 */

interface Props {
  widget: DashboardWidget;
  dataset?: DashboardDataset;
  result?: QueryResult;
  widgets?: DashboardWidget[];
  runtime?: Record<string, DashboardRuntimeData>;
  value?: ComponentFilterValue;
  onChange: (value: ComponentFilterValue) => void;
}

export default function ComponentFilterBar({ widget, dataset, result, widgets, runtime, value, onChange }: Props) {
  const { t } = useI18n();
  const { valuesOf, load, sourceKey } = useFieldValues(widget.datasetId, dataset, t);
  const dateFields = dateFilterFieldsOf(widget, dataset);
  const choices = (widget.filterFields ?? []).filter(field => field !== "date" && !dateFields.includes(field));
  const bar = useFilterPreload<HTMLDivElement>(widget.filtersEnabled ? choices : [], load);
  const seeds = useMemo(() => {
    const fields = widget.filtersEnabled ? widget.filterFields ?? [] : [];
    return new Map(fields.filter(f => f !== "date").map(f => [f, immediateChoices(widget, f, result)]));
  }, [widget, result]);
  if (!widget.filtersEnabled || !(widget.filterFields?.length)) return null;
  const labelOf = (field: string) => (field === "date" ? "日期" : dataset?.dimensionLabels?.[field] || field);
  const current: ComponentFilterValue = value ?? { selections: {} };
  const limit = datasetDates(dataset);
  const effective = viewerDates(dataset, current);
  const selected = current.start && current.end;
  const clipped = selected && effective && (effective.start !== current.start || effective.end !== current.end);
  const shown = selected ? current : emptyDates(limit) ? undefined : limit;
  const patch = (change: Partial<ComponentFilterValue>) => onChange({ ...current, ...change, selections: change.selections ?? current.selections });
  return (
    <div ref={bar} className="dash-component-filters" onMouseDown={(event) => event.stopPropagation()}>
      {widget.filterFields.map((field) => {
        if (field === "date" && !dateFields.includes(field)) return null;
        if (dateFields.includes(field)) {
          if (field !== dateFields[0]) return null;
          return (
            <span className="dash-component-date" key={field}>
              <DateRangePicker
                start={shown?.start ?? ""}
                end={shown?.end ?? ""}
                onChange={(start, end) => patch({ start, end })}
              />
              {selected && <button type="button" className="icon-btn" title="清除组件日期筛选，保留看板和取数范围"
                aria-label="清除组件日期筛选" onClick={() => patch({ start: undefined, end: undefined })}><X size={12} /></button>}
              {emptyDates(effective) ? <small role="status">日期无交集</small>
                : clipped && <small role="status">实际 {effective.start} — {effective.end}</small>}
            </span>
          );
        }
        const got = valuesOf(field);
        const pending = !got.values.length && (got.loading || got.failed);
        const options = pending ? seeds.get(field) ?? [] : got.values;
        return (
          <span className="dash-component-select" key={field}>
            <V1MultiSelect
              sourceKey={sourceKey}
              ariaLabel={labelOf(field)}
              options={options}
              fallback={pending && !options.length && widgets && runtime
                ? () => dashboardChoices(widgets, runtime, widget.datasetId, field) : undefined}
              values={current.selections[field] ?? []}
              onChange={(next) => patch({ selections: { ...current.selections, [field]: next } })}
              onOpen={() => void load(field)}
              placeholder={labelOf(field)}
              loading={got.loading}
              failed={got.failed}
              truncated={got.truncated}
              searchable={got.loading || got.failed || options.length > 12 || got.truncated}
            />
          </span>
        );
      })}
    </div>
  );
}
