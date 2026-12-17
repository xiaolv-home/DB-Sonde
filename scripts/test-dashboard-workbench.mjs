import assert from "node:assert/strict";
import { setImmediate as tick, setTimeout as wait } from "node:timers/promises";
import { loadSrc } from "./lib/load-src.mjs";

const {
  createDashboard, createWidget, normalizeDashboard, arrange, applyLayout, selectionFor,
  createStarter, planWidgetReads, createWidgetLoader, createDatasetQueryRuntime,
} = loadSrc("dashboard-workbench", {
  "src/features/dashboard/domain.ts": "{ createDashboard, createWidget, normalizeDashboard }",
  "src/features/dashboard/studio/arrange.ts": "{ arrange, applyLayout, selectionFor }",
  "src/features/dashboard/studio/starters.ts": "{ createStarter }",
  "src/features/dashboard/widgetPlan.ts": "{ planWidgetReads }",
  "src/features/dashboard/widgetLoader.ts": "{ createWidgetLoader }",
  "src/features/dashboard/queryRuntime.ts": "{ createDatasetQueryRuntime }",
});

// Toggling the inspector only changes a local display preference. A fresh
// dashboard module must see the previous choice without reopening a document.
const readInspector = () => loadSrc("dashboard-inspector", {
  "src/features/dashboard/studio/inspectorVisibility.ts": "{ useInspectorVisibility }",
}).useInspectorVisibility.getState;
const inspector = readInspector();
assert.equal(inspector().open, true);
inspector().toggle();
assert.equal(inspector().open, false);
const restoredInspector = readInspector();
assert.equal(restoredInspector().open, false);
restoredInspector().toggle();
assert.equal(restoredInspector().open, true);

const source = {
  id: "main", connectionId: "local", sql: "SELECT 1", fields: [
    { name: "private", role: "measure", hidden: true },
    { name: "day", type: "date", role: "dimension" },
    { name: "region", role: "dimension" },
    { name: "sales", role: "measure" },
    { name: "orders", role: "measure" },
  ],
};
const doc = createDashboard();
const summary = createStarter("summary", source, "orders", "region");
assert.deepEqual(summary.map(c => c.type), ["kpi", "kpi", "line", "ranking"]);
assert.equal(summary[0].bindings.measures[0], "orders");
assert.deepEqual(summary[2].bindings.dimensions, ["day"]);
assert.deepEqual(summary[3].bindings.dimensions, ["region"]);
const detail = createStarter("detail", source);
const savedTable = normalizeDashboard({ ...doc, widgets: detail }).widgets[0];
assert.equal(savedTable.options.table.freezeHeader, true);
assert.equal(savedTable.bindings.measures.includes("private"), false);
assert.deepEqual(createStarter("compare", source).map(c => c.type), ["bar", "pie", "table"]);

const cards = [1, 4, 9].map((x, i) => ({ ...createWidget("text"), x, y: 1, w: 2, h: 2, id: String(i) }));
const child = { ...cards[0], parentId: "tab", tabId: "inner", id: "child" };
const board = { ...doc, widgets: [...cards, child] };
assert.deepEqual(selectionFor(board.widgets, ["0"], child.id, true), ["child"]);
assert.deepEqual(selectionFor(cards, ["0", "1"], "0", true), ["1"]);
assert.deepEqual(arrange(cards, "across").map(c => c.x), [1, 5, 9]);
assert.deepEqual(arrange(cards, "left"), []);
assert.deepEqual(arrange(cards, "column").map(c => c.y), [1, 3, 5]);
assert.deepEqual(arrange(cards, "row").map(c => c.w), [4, 4, 4]);
assert.deepEqual(arrange(cards, { dx: 20, dy: -8 }).map(c => [c.x, c.y]), [[2, 0], [5, 0], [10, 0]]);
assert.equal(applyLayout(board, ["0"], { dx: 0, dy: 0 }), board);
const moved = applyLayout(board, ["0"], { dx: 3, dy: 0 });
assert.equal(moved.widgets[1].y, 3);
assert.equal(moved.widgets[2], cards[2]);
assert.equal(moved.widgets[3], child);
assert.equal(board.widgets[1].y, 1);

const line = { ...createWidget("line", source.id), filterFields: ["city"], filtersEnabled: true };
line.options.chart = { drillDimensions: ["store"] };
const other = { ...createWidget("table", source.id), visible: false };
const dataBoard = { ...doc, widgets: [line, other, createWidget("text", source.id)],
  datasets: [source, { ...source, id: "unused" }],
  filters: [{ id: "r", kind: "select", field: "region", scope: "global", defaultValue: "east" }] };
const plans = preview => planWidgetReads(dataBoard, {}, undefined,
  { [line.id]: { selections: { city: ["A", "B"] } } },
  { [line.id]: [{ dimension: "state", value: "north" }] }, preview);
const [first, second] = plans(false);
assert.equal(plans(false).length, 2);
assert.equal(plans(true).length, 1);
assert.deepEqual(first.filters.map(f => f.field), ["region", "city", "state"]);
assert.deepEqual(first.dataset.groupBy, ["store"]);
assert.equal(second.filters.length, 1);
assert.equal(second.rows, 200000);
line.title = "new name";
line.x = 2;
assert.equal(plans(false)[0].key, first.key);

let runtime;
const loader = createWidgetLoader(next => { runtime = next; });
const result = n => ({ columns: [{ name: "n" }], rows: [[n]] });
const queue = [];
const read = (plan, dataset) => new Promise((resolve, reject) => queue.push({ plan, dataset, resolve, reject }));
const sync = (items, version = 1) => loader.sync("board", items, version, null, read);
const plan = id => ({ ...first, id, key: id });
const tasks = [{ ...plan("kpi"), compare: true }, plan("a"), plan("b"), plan("c")];
sync(tasks);
assert.equal(queue.length, 3);
queue[0].resolve(result(1));
await tick();
assert.equal(queue[3].plan.id, "c", "primary cards before comparisons");
queue[1].resolve(result(2));
queue[2].resolve(result(3));
await tick();
assert.equal(queue.length, 6);
assert.equal(queue[4].plan.id, "kpi");
assert.ok(queue[4].dataset.metricScope);
queue.slice(3).forEach((job, i) => job.resolve(result(i + 4)));
await tick();
assert.equal(runtime.kpi.comparison.year.rows[0][0], 6);
sync(tasks);
assert.equal(queue.length, 6);
sync([tasks[1]], 2);
assert.equal(runtime.a.result.rows[0][0], 2);
queue[6].reject(new Error("offline"));
await tick();
assert.match(runtime.a.error, /offline/);
assert.ok(runtime.a.result);
loader.retry("a");
loader.retry("a");
assert.equal(queue.length, 8);
sync([tasks[1]], 3);
queue[8].resolve(result(30));
queue[7].resolve(result(20));
await tick();
assert.equal(runtime.a.result.rows[0][0], 30, "late results must not replace a newer refresh");
sync([{ ...tasks[1], key: "old" }], 3);
sync([{ ...tasks[1], key: "final" }], 3);
await wait(100);
assert.equal(queue.length, 10);
assert.equal(queue[9].plan.key, "final");
sync([], 3);
queue[9].resolve(result(40));
await tick();
assert.deepEqual(runtime, {});
loader.dispose();

let calls = 0;
const cache = createDatasetQueryRuntime({ readQuery: async () => result(++calls) });
const query = (name) => cache.executeDataset({ ...source, sql: "SELECT " + name }, key => key);
const one = await query(1);
one.rows[0][0] = -1;
assert.equal((await query(1)).rows[0][0], 1);
const large = { columns: Array(1001).fill({ name: "v" }), rows: Array(1000).fill([1]) };
cache.primeQueryCache("local", undefined, "SELECT 2", [], 1000, large);
assert.equal((await query(2)).rows[0][0], 2, "oversized results are not retained");
assert.equal((await query(1)).rows[0][0], 1);
cache.dispose();
console.log("dashboard workbench checks passed");
