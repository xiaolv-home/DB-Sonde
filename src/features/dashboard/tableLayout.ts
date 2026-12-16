import "./tableLayout.runtime.js";
import type { DashboardTableOptions } from "./domain";
import type { TableColumnSpec } from "./pivot";

export type TableLayoutChange = (widgetId: string, patch: Partial<DashboardTableOptions>) => void;

type TableSpacing = Required<Pick<DashboardTableOptions,
  "headerHeight" | "rowHeight" | "cellPadding" | "dimensionWidth" | "metricWidth">>;

interface TableLayoutApi {
  spacing(options: DashboardTableOptions): TableSpacing;
  layout(columns: Pick<TableColumnSpec, "kind" | "key">[], options: DashboardTableOptions, viewport: number): {
    widths: number[];
    width: number;
    offsets: number[];
  };
}

export const tableLayout = (globalThis as unknown as { __DASH_TABLE_LAYOUT__: TableLayoutApi }).__DASH_TABLE_LAYOUT__;
