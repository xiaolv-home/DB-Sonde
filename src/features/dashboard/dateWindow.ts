import type { DashboardDataset } from "./domain";
import { isCalendarDay } from "../../lib/dates";

export interface DateWindow {
  start: string;
  end: string;
}

/** Undefined means all dates. Keep a disjoint intersection distinct from an unrestricted window. */
export function intersectDates(...ranges: (Partial<DateWindow> | undefined)[]): DateWindow | undefined {
  let start = "", end = "";
  for (const range of ranges) {
    if (range?.start && (!start || range.start > start)) start = range.start;
    if (range?.end && (!end || range.end < end)) end = range.end;
  }
  return start && end ? { start, end } : undefined;
}

export function emptyDates(range?: DateWindow): boolean {
  return !!range && (!isCalendarDay(range.start) || !isCalendarDay(range.end) || range.start > range.end);
}

/** The compiled query already includes the board and inspector restrictions. */
export function datasetDates(dataset?: DashboardDataset): DateWindow | undefined {
  return dataset?.metricScope ?? dataset?.compiledFrom?.query.dateRange;
}

export function viewerDates(dataset: DashboardDataset | undefined, value: Partial<DateWindow>) {
  const limit = datasetDates(dataset);
  if (!value.start && !value.end) return limit;
  return intersectDates(dataset?.usesDefaultDates ? undefined : limit, value);
}

export function unavailableScope(dataset: DashboardDataset): boolean {
  return !!dataset.compiledFrom?.query.emptyScope || emptyDates(datasetDates(dataset));
}
