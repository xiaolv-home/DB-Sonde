import { isTimeField, type Dataset, type DatasetField } from "../../datasets/domain";
import { createWidget, type DashboardWidgetType } from "../domain";
import { addToShelf } from "./smart";
import { TYPE_META } from "./catalog";

export const starters = [
  { id: "summary", label: "经营概览", hint: "核心指标、趋势与排名" },
  { id: "compare", label: "分类对比", hint: "类别对比、占比与明细" },
  { id: "detail", label: "数据明细", hint: "全宽表格、冻结表头" },
] as const;
export type Starter = typeof starters[number]["id"];
export const labelOf = (field: DatasetField) => field.label || field.name;

export function starterFields(dataset?: Dataset) {
  const fields = dataset?.fields.filter(f => !f.hidden) ?? [];
  const dims = fields.filter(f => f.role === "dimension");
  const measures = fields.filter(f => f.role === "measure");
  return { dims, measures, date: dims.find(isTimeField), category: dims.find(f => !isTimeField(f)) ?? dims[0] };
}

export function createStarter(kind: Starter, dataset?: Dataset, measureName?: string, categoryName?: string) {
  const { dims, measures, date, category } = starterFields(dataset);
  const by = dims.find(f => f.name === categoryName) ?? category;
  const primary = measures.find(f => f.name === measureName) ?? measures[0];
  const metrics = primary ? [primary, ...measures.filter(m => m !== primary)] : [];
  const make = (type: DashboardWidgetType, x: number, y: number, w: number, h: number,
    fields: (DatasetField | undefined)[], values: (DatasetField | undefined)[]) => {
    const metric = values[0] && labelOf(values[0]);
    const dim = fields[0] && labelOf(fields[0]);
    const view = type === "ranking" ? "排名" : type === "pie" ? "占比" : type === "line" ? "趋势" : "对比";
    const title = type === "table" ? "数据明细" : type === "kpi" ? metric :
      metric && dim ? metric + " · " + dim + view : undefined;
    let card = createWidget(type, dataset?.id, title || TYPE_META[type].label);
    for (const f of fields) if (f) card = addToShelf(card, type === "table" ? "rows" : "dimensions", f.name, dataset);
    for (const m of values) if (m) card = addToShelf(card, "measures", m.name, dataset);
    const options = type === "table"
      ? { ...card.options, table: { ...card.options.table, grouping: true, freezeHeader: true } }
      : { ...card.options, chart: { ...card.options.chart, grouping: true } };
    return { ...card, options, x, y, w, h };
  };
  const table = (y: number, h: number) => make("table", 0, y, 12, h,
    by ? [by, ...dims.filter(d => d !== by).slice(0, 3)] : [], metrics.slice(0, 6));
  if (kind === "detail") return [table(0, 9)];
  if (kind === "compare") return [
    make("bar", 0, 0, 7, 5, [by], [primary]),
    make("pie", 7, 0, 5, 5, [by], [primary]), table(5, 6),
  ];
  const top = metrics.length ? metrics.slice(0, 3) : [undefined, undefined, undefined];
  return [
    ...top.map((m, i) => make("kpi", i * 12 / top.length, 0, 12 / top.length, 3, [], [m])),
    make(date || !dataset ? "line" : "bar", 0, 3, 8, 5, [date ?? by], [primary]),
    make("ranking", 8, 3, 4, 5, [by], [primary]),
  ];
}
