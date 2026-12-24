import type { DashboardDataset, DashboardWidget } from "./domain";

/** Date controls must have a real query axis even when there is no outer date limit. */
export function dateFilterFieldsOf(widget: DashboardWidget, dataset: DashboardDataset | undefined): string[] {
  const query = dataset?.compiledFrom?.query;
  const axis = query?.dateField ?? query?.dateRange?.field;
  if (!axis && !dataset?.metricIds?.length) return [];
  return (widget.filterFields ?? []).filter(field => field === "date" || field === axis);
}
