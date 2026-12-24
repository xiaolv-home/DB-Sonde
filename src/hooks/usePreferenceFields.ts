import { useShallow } from "zustand/react/shallow";
import type { Preferences, PreferenceKey } from "../lib/preferenceModel";
import { usePreferences } from "../store/preferences";

/** Subscribe once per view. Unrelated settings should not re-render a grid or editor. */
export function usePreferenceFields<K extends PreferenceKey>(...keys: K[]): Pick<Preferences, K> {
  return usePreferences(useShallow(state => {
    const fields = {} as Pick<Preferences, K>;
    for (const key of keys) fields[key] = state[key];
    return fields;
  }));
}
