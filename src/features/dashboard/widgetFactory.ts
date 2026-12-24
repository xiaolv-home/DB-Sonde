import type { TranslationKey } from "../../i18n";
import type { Preferences } from "../../lib/preferenceModel";
import type { DashboardWidgetType, DashboardTableOptions } from "./domain";

type Translate = (key: TranslationKey, variables?: Record<string, string | number>) => string;

/** 组件类型 → 默认标题(i18n)。 */
export function widgetTitle(type: DashboardWidgetType, t: Translate): string {
  const key = `dashboard.widget.${type}` as TranslationKey;
  return t(key);
}

/** Applied only at the explicit add action. Loading and cloning retain the stored options. */
export function tableDefaults(prefs: Preferences): DashboardTableOptions {
  return {
    density: prefs.boardDensity, pageSize: prefs.boardPageSize, stripe: prefs.boardStripes,
    freezeHeader: prefs.boardFreezeHeader, freezeDimensions: prefs.boardFreezeDimensions,
    grouping: prefs.boardGrouping,
  };
}
