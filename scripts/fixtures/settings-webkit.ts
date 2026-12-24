import { EditorView } from "@codemirror/view";
import { preferencesKey, updatePreferences, usePreferences, installPreferenceDisplay } from "../../src/store/preferences";

const tick = () => new Promise(resolve => setTimeout(resolve, 65));
const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };
const find = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error("missing " + selector);
  return element;
};
const click = async (selector: string) => { find(selector).click(); await tick(); };
const select = async (name: string, value: string) => {
  const node = find("#pref-" + name) as HTMLSelectElement;
  node.value = value;
  node.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
};

export async function checkSettings(tests: string[]) {
  const cleanup = installPreferenceDisplay();
  const editor = find(".sql-editor .cm-editor");
  const view = EditorView.findFromDOM(editor)!;
  const sql = view.state.doc.toString();
  const selection = view.state.selection;
  const grid = find(".grid");
  const size = (el: HTMLElement) => getComputedStyle(el).fontSize;
  const sizes = () => [size(document.body), size(find(".g-cell-text")), size(editor)].join(" ");
  check(sizes() === "14px 14px 17.5px", "font defaults " + sizes());
  const shortcut = () => window.dispatchEvent(new KeyboardEvent("keydown",
    {key:",", code:"Comma", metaKey:true, bubbles:true, cancelable:true}));
  shortcut();
  await tick();
  const dialog = find(".pref-dialog") as HTMLDialogElement;
  check(dialog.open && dialog.scrollWidth <= dialog.clientWidth, "settings fit");
  await select("uiSize", "15");
  check(sizes() === "15px 14px 17.5px", "UI size leaked to data or SQL");
  await select("dataSize", "18");
  await select("sqlSize", "19.5");
  check(sizes() === "15px 18px 19.5px", "independent fonts " + sizes());
  check(JSON.parse(localStorage.getItem("sonde.preferences.v1")!).sqlSize === 19.5, "settings not persisted");
  await click(".pref-section-title button");
  check(sizes() === "13px 13px 16.5px", "legacy font sizes");
  await click(".pref-dialog footer .pref-link");
  await click(".pref-dialog footer .primary");
  check(sizes() === "14px 14px 17.5px", "reset failed");
  tests.push("preferences: original sizes, independent font scales, persistence and scoped defaults");

  const search = find(".pref-search input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "NULL");
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
  check(dialog.querySelectorAll(".pref-row").length === 1, "cross-category search");
  await select("nullText", "∅");
  check(find(".g-cell.null").textContent === "∅", "NULL presentation");
  await click(".pref-main nav button:nth-child(3)");
  grid.scrollTop = 290;
  await tick();
  await select("rowHeight", "35");
  check(grid.scrollTop === 350 && find(".g-row").offsetHeight === 35, "lost row anchor " + grid.scrollTop);
  await click("#pref-showTypes");
  check(getComputedStyle(find(".gh-type")).display === "none", "column types still shown");
  await click(".pref-main nav button:nth-child(2)");
  await click("#pref-lineNumbers");
  await click("#pref-wrap");
  check(!editor.querySelector(".cm-lineNumbers") && !editor.querySelector(".cm-lineWrapping"), "editor switches");
  check(EditorView.findFromDOM(editor) === view && view.state.doc.toString() === sql &&
    view.state.selection.eq(selection) && find(".grid") === grid, "settings remounted or edited workspace");
  await select("sqlLineHeight", "1.8");
  await click("#pref-sqlFolding");
  await select("whitespace", "trailing");
  const line = editor.querySelector<HTMLElement>(".cm-content")!;
  check(Math.abs(parseFloat(getComputedStyle(line).lineHeight) - 31.5) < 1, "SQL line height");
  check(!!editor.querySelector(".cm-foldGutter"), "folding gutter missing");
  await click('[data-category="python"]');
  await select("pySize", "21");
  await select("pyIndent", "4");
  check(size(find(".pref-python")) === "21px", "Python font preview");
  check(size(editor) === "17.5px" && getComputedStyle(document.documentElement).getPropertyValue("--py-size") === "21px",
    "Python size leaked to SQL");
  await click('[data-setting="pySize"] .pref-reset');
  check(usePreferences.getState().pySize === 15 && usePreferences.getState().pyIndent === 4, "single reset");
  await click('[data-category="dashboard"]');
  await click("#pref-boardFreezeHeader");
  await click('[data-category="export"]');
  await select("csvSeparator", ";");
  check(find(".pref-csv").textContent?.startsWith("item;price"), "CSV preview");
  await click('[data-category="layout"]');
  await select("processInterval", "30");
  const prefs = usePreferences.getState();
  check(!prefs.boardFreezeHeader && prefs.csvSeparator === ";" && prefs.processInterval === 30, "cross-category values");
  check(EditorView.findFromDOM(editor) === view && view.state.doc.toString() === sql &&
    view.state.selection.eq(selection) && find(".grid") === grid, "cross-category edits changed workspace");
  tests.push("preferences: code folding, Python isolation, single reset, dashboard, export and monitoring");
  await click('[data-category="history"]');
  await select("history", "off");
  check(usePreferences.getState().history === "off", "history choice");
  await click('[data-category="appearance"]');
  await select("uiSize", "16");
  await select("dataSize", "19");
  await select("sqlSize", "26");
  await select("language", "en");
  await click('[data-category="grid"]');
  await select("rowHeight", "25");
  const cellText = find(".g-cell-text");
  check(sizes() === "16px 19px 26px" && grid.scrollTop === 250 &&
    cellText.scrollHeight <= cellText.parentElement!.clientHeight + 1, "compact maximum fonts " + sizes() + " " + grid.scrollTop);
  check(find(".pref-scroll").scrollWidth <= find(".pref-scroll").clientWidth, "settings overflow");
  const damaged = JSON.stringify({ uiSize: 15, sqlSize: -3, history: "off" });
  localStorage.setItem(preferencesKey, damaged);
  window.dispatchEvent(new StorageEvent("storage", { key: preferencesKey }));
  await tick();
  check(!!find(".pref-repair") && !updatePreferences({ uiSize: 14 }) &&
    localStorage.getItem(preferencesKey) === damaged, "corrupt preferences overwritten");
  const store = Storage.prototype.setItem;
  try {
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith(preferencesKey + ".backup.")) throw Error("out of space");
      store.call(this, key, value);
    };
    await click(".pref-repair button");
    check(!!find(".pref-repair") && localStorage.getItem(preferencesKey) === damaged, "backup failure changed settings");
  } finally {
    Storage.prototype.setItem = store;
  }
  await click(".pref-repair button");
  check(!dialog.querySelector('footer [role="alert"]'), "successful retry left a stale backup warning");
  check(!document.querySelector(".pref-repair") && usePreferences.getState().uiSize === 15 &&
    usePreferences.getState().sqlSize === 17.5 && usePreferences.getState().history === "off", "repair changed valid options");
  check(view.state.doc.toString() === sql && view.state.selection.eq(selection), "repair changed SQL text or selection");
  tests.push("preferences: extreme size combination, locale switch and recovery with unsaved SQL");
  await click(".pref-dialog footer .primary");
  await tick();
  check(!document.querySelector(".pref-dialog"), "settings still open");
  cleanup();
  tests.push("preferences: search, NULL, grid anchor, editor selection and history policy");
}
