import { readStoredText } from "../lib/jsonStorage";

/** 界面主题。
 *
 *  DOM 上是两个属性:`data-theme` 只有 dark / light 两个值,所有「亮暗不同」的规则
 *  (代码配色、图表、画布)都认它;`data-palette` 只在明暗之内再换一套色,目前只有 paper。
 *  所以加一套浅色不用动那些规则,只要在 styles/tokens.css 里补一组 token,再往下面登记一行。 */

export const THEMES = [
  { id: "dark", zh: "墨", name: "Ink", zhHint: "石墨底色与钢蓝高亮", hint: "Graphite surfaces, steel-blue accent", swatch: ["#1e252e", "#181d23", "#d6dae2", "#88afd6"] },
  { id: "light", zh: "霜", name: "Frost", zhHint: "冷灰面板与白色编辑区", hint: "Cool gray chrome, white editor", swatch: ["#eaf0f5", "#ffffff", "#1d2935", "#305e89"] },
  { id: "paper", zh: "纸", name: "Paper", zhHint: "暖灰面板与象牙白编辑区", hint: "Warm gray chrome, ivory editor", swatch: ["#eee8dd", "#fffcf6", "#2b2926", "#385f82"] },
] as const;

export type Theme = (typeof THEMES)[number]["id"];

export const isTheme = (value: unknown): value is Theme => THEMES.some((theme) => theme.id === value);

export const readStoredTheme = () => readStoredText<Theme>("theme", "dark", isTheme);

/** 给只认明暗的第三方(React Flow 的 colorMode)用。 */
export const themeBase = (theme: Theme): "dark" | "light" => (theme === "dark" ? "dark" : "light");

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.setAttribute("data-theme", themeBase(theme));
  if (theme === "paper") root.setAttribute("data-palette", "paper");
  else root.removeAttribute("data-palette");
}
