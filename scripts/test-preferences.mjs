// Bundle a new store for every launch, keeping the same isolated browser storage.
import assert from "node:assert/strict";
import { loadSrc } from "./lib/load-src.mjs";
import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";

const code = buildSync({
  entryPoints: ["src/store/preferences.ts"], bundle: true, format: "cjs", write: false,
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
const storage = new Map([["dataPageSize", "500"], ["aggFn", "median"]]);
function launch(readOnly = false) {
  const module = { exports: {} };
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => {
      if (readOnly) throw Error("out of space");
      storage.set(key, value);
    },
  };
  runInNewContext(code, { window: {}, module, localStorage });
  return module.exports;
}
const first = launch();
const prefs = first.usePreferences.getState();
assert.equal(prefs.pageSize, 500);
assert.equal(prefs.aggregate, "median");
assert.deepEqual([prefs.uiSize, prefs.dataSize, prefs.sqlSize], [14, 14, 17.5]);
assert.equal(storage.size, 2, "startup must not rewrite old storage");
assert(first.updatePreferences({ uiSize: 15, history: "off", stripes: false }));
const reopened = launch();
assert.deepEqual(JSON.parse(JSON.stringify(reopened.usePreferences.getState())), {
  ...prefs, uiSize: 15, history: "off", stripes: false,
});
for (const patch of [{ sqlSize: 888 }, { dataSize: NaN }, { rowHeight: 0 }, { wrap: "1" }, { pageSize: 123 }]) {
  assert.equal(reopened.updatePreferences(patch), false);
}
const blocked = launch(true);
assert.equal(blocked.updatePreferences({ history: "all" }), false);
assert.equal(blocked.usePreferences.getState().history, "off");
storage.set("sonde.preferences.v1", "{bad");
const broken = launch();
assert.equal(broken.usePreferences.getState().history, "off");
assert.equal(broken.updatePreferences({ sqlSize: 20 }), false);
assert.equal(storage.get("sonde.preferences.v1"), "{bad");
assert(broken.repairPreferences());
assert(Array.from(storage.entries()).some(([k, v]) => k.startsWith("sonde.preferences.v1.backup.") && v === "{bad"));
assert.equal(launch().usePreferences.getState().history, "off");

const key = "sonde.preferences.v1";
const damaged = '{"sqlSize":22,"queryLimit":-50,"csvHeaders":false,"history":"unknown","__proto__":{"polluted":1}}';
storage.set(key, damaged);
const partial = launch(true);
assert.equal(partial.usePreferences.getState().sqlSize, 22);
assert.equal(partial.usePreferences.getState().history, "off");
assert.equal(partial.usePreferences.getState().csvHeaders, false);
assert.equal(partial.usePreferences.getState().queryLimit, 100000);
assert.equal(partial.repairPreferences(), false);
assert.equal(storage.get(key), damaged, "never replace a damaged record before backup succeeds");
assert(launch().repairPreferences());
assert.equal(launch().usePreferences.getState().sqlSize, 22);
assert(!storage.get(key).includes("__proto__"));
const other = launch();
assert(launch().updatePreferences({ boardGrouping: true, history: "off" }));
assert(other.updatePreferences({ pyIndent: 4 }));
assert.equal(launch().usePreferences.getState().boardGrouping, true, "another window's update is retained");

const { choices, defaults, validPreferences, labels, categories, tableDefaults, dash } = loadSrc("preference-model", {
  "src/lib/preferenceModel.ts": "*", "src/features/settings/catalog.ts": "{ labels, categories }",
  "src/features/dashboard/widgetFactory.ts": "{ tableDefaults }",
  "src/features/dashboard/dashboardService.ts": "* as dash",
});
assert(validPreferences(defaults));
assert.deepEqual(Object.keys(choices).sort(), Object.keys(defaults).sort());
for (const [name, values] of Object.entries(choices)) {
  assert(labels[name] && categories.some(group => group.id === labels[name][0]), name);
  for (const option of values) assert(validPreferences({ [name]: option }));
  for (const option of [null, NaN, Infinity, -Infinity, [], {}, "invalid", undefined]) {
    assert(!validPreferences({ [name]: option }), name);
  }
}
const input = dash.create({ title: "test" });
const original = dash.addWidget(input, { type: "table" }).doc;
const options = tableDefaults({ ...defaults, boardFreezeHeader: false, boardDensity: "compact", boardPageSize: 50 });
const updated = dash.addWidget(original, { type: "table", tableDefaults: options }).doc;
assert.equal(updated.widgets[0].options.table, undefined);
assert.deepEqual(updated.widgets[1].options.table, {
  freezeHeader: false, freezeDimensions: true, density: "compact", pageSize: 50, stripe: true, grouping: false,
});
assert.equal(dash.addWidget(input, { type: "bar", tableDefaults: options }).doc.widgets[0].options.table, undefined);
console.log("preferences: defaults, validation, persistence, safe repair, window isolation and new table defaults");
