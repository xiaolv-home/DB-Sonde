// Device-local presentation and editor preferences only. Never store workspace data here.
export const pageSizes = [100, 200, 500, 1000] as const;
export const aggregates = ["sum", "avg", "median", "min", "max", "count"] as const;
const flag = [false, true] as const;
const sizes = (min: number, max: number, step = 1) =>
  Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step);

export const choices = {
  uiSize: sizes(12, 16), dataSize: sizes(11, 19), sqlSize: sizes(12, 26, 0.5),
  sqlFont: ["default", "system", "menlo"],
  wrap: flag, lineNumbers: flag, activeLine: flag, uppercase: flag, punctuation: flag,
  suggestions: flag, indent: [2, 4, 8], queryLimit: [1000, 5000, 10000, 50000, 100000],
  sqlLineHeight: [1.4, 1.5, 1.65, 1.8, 2], sqlFolding: flag, bracketMatch: flag,
  autoPairs: flag, matchSelection: flag, whitespace: ["none", "trailing", "all"],
  pySize: sizes(12, 24), pyOutputSize: sizes(11, 20, 0.5), pyIndent: [2, 4, 8],
  pyWrap: flag, pyLineNumbers: flag, pyFolding: flag, pySuggestions: flag, pyFollow: flag,
  pageSize: pageSizes, aggregate: aggregates, rowHeight: [25, 29, 35, 42], commentHeaders: flag,
  stripes: flag, columnLines: flag, numericRight: flag, showTypes: flag,
  nullText: ["NULL", "(null)", "—", "∅"],
  statusBar: flag, reduceMotion: flag, toastDuration: [2000, 3200, 5000, 8000],
  hintDelay: [0, 220, 400, 700, 1000], processInterval: [3, 5, 10, 30, 60], showSystemProcesses: flag,
  history: ["all", "success", "off"], historyScope: ["all", "current"], historyStatus: ["all", "ok", "error"],
  aiSampleRows: [5, 10, 20, 50],
  csvSeparator: [",", ";", "tab"], csvEndings: ["CRLF", "LF"], csvBom: flag,
  csvHeaders: flag, csvQuote: flag, jsonIndent: [0, 2, 4],
  boardDensity: ["compact", "normal", "relaxed"], boardPageSize: [10, 20, 50, 100],
  boardFreezeHeader: flag, boardFreezeDimensions: flag, boardStripes: flag, boardGrouping: flag,
} as const;

export type Preferences = { -readonly [K in keyof typeof choices]: typeof choices[K][number] };
export type PreferenceKey = keyof Preferences;

// Keep existing behavior and add one pixel to the original text sizes.
export const defaults: Preferences = {
  uiSize: 14, dataSize: 14, sqlSize: 17.5,
  sqlFont: "default", wrap: true, lineNumbers: true, activeLine: true, uppercase: true,
  punctuation: true, suggestions: true, indent: 2, queryLimit: 100000,
  sqlLineHeight: 1.65, sqlFolding: false, bracketMatch: true, autoPairs: true, matchSelection: true, whitespace: "none",
  pySize: 15, pyOutputSize: 13.5, pyIndent: 2, pyWrap: false, pyLineNumbers: true, pyFolding: true,
  pySuggestions: true, pyFollow: true,
  pageSize: 200, aggregate: "sum", rowHeight: 29, commentHeaders: false, stripes: true, columnLines: true,
  numericRight: true, showTypes: true, nullText: "NULL",
  hintDelay: 220, processInterval: 3, showSystemProcesses: false, historyScope: "all", historyStatus: "all",
  aiSampleRows: 50, csvSeparator: ",", csvEndings: "CRLF", csvBom: true, csvHeaders: true, csvQuote: false, jsonIndent: 2,
  boardDensity: "normal", boardPageSize: 20, boardFreezeHeader: true, boardFreezeDimensions: true,
  boardStripes: true, boardGrouping: false,
  statusBar: true, reduceMotion: false, toastDuration: 3200, history: "all",
};

export function acceptsPreference<K extends PreferenceKey>(key: K, value: unknown): value is Preferences[K] {
  return Object.prototype.hasOwnProperty.call(choices, key) && choices[key].some(option => option === value);
}

export function validPreferences(value: unknown): value is Partial<Preferences> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, v]) => acceptsPreference(key as PreferenceKey, v));
}

/** Only called after a failed validation. Retain known valid fields, never trust unknown keys. */
export function recoverFields(value: unknown): Partial<Preferences> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => acceptsPreference(key as PreferenceKey, v)));
}
