import { ArrowUpRight, Check, Minus, Plus } from "lucide-react";
import { useI18n } from "../../hooks/useI18n";
import { clampPaneHeight, PY_OUTPUT_MIN_HEIGHT, RESULT_MIN_HEIGHT } from "../../lib/paneSizes";
import { acceptsPreference, choices, defaults, type PreferenceKey } from "../../lib/preferenceModel";
import { useApp } from "../../store/appStore";
import { updatePreferences, usePreferences } from "../../store/preferences";
import { isSyntaxTheme, SYNTAX_THEMES } from "../../store/syntaxThemes";
import { THEMES } from "../../store/themes";
import { useInspectorVisibility } from "../dashboard/studio/inspectorVisibility";
import { type ExistingKey, type SettingKey } from "./catalog";

type ControlProps = { id: string; label: string };

function Switch({ id, label, checked, onChange }: ControlProps & { checked: boolean; onChange: () => void }) {
  return <button id={id} className="pref-switch" role="switch" aria-label={label}
    aria-checked={checked} onClick={onChange}><span /></button>;
}

function SizeControl({ id, label, name }: ControlProps & { name: "uiSize" | "dataSize" | "sqlSize" | "pySize" | "pyOutputSize" }) {
  const value = usePreferences(s => s[name]);
  const options = choices[name];
  const index = options.indexOf(value);
  const set = (size: number) => updatePreferences({ [name]: size });
  return <div className="pref-stepper">
    <button aria-label={label + " −"} disabled={index <= 0} onClick={() => set(options[index - 1])}><Minus size={13} /></button>
    <select aria-label={label} id={id} value={value} onChange={e => set(Number(e.target.value))}>
      {options.map(v => <option key={v} value={v}>{v} px</option>)}
    </select>
    <button aria-label={label + " +"} disabled={index === options.length - 1} onClick={() => set(options[index + 1])}><Plus size={13} /></button>
  </div>;
}

export function isLocalSetting(name: SettingKey): name is PreferenceKey {
  return Object.prototype.hasOwnProperty.call(defaults, name);
}

export function PreferenceControl({ name, id, label }: ControlProps & { name: PreferenceKey }) {
  const value = usePreferences(s => s[name]);
  const { language, t } = useI18n();
  const zh = language === "zh-CN";
  const set = (next: unknown) => {
    if (acceptsPreference(name, next)) updatePreferences({ [name]: next });
  };
  if (typeof value === "boolean") return <Switch id={id} label={label} checked={value} onChange={() => set(!value)} />;
  if (name === "uiSize" || name === "dataSize" || name === "sqlSize" || name === "pySize" || name === "pyOutputSize") return <SizeControl id={id} label={label} name={name} />;
  const options = choices[name];
  function describe(option: string | number | boolean) {
    if (name === "aggregate" && acceptsPreference("aggregate", option)) return t(`agg.${option}`);
    if (name === "queryLimit") return Number(option).toLocaleString(language);
    if (name === "processInterval") return option + (zh ? " 秒" : " s");
    if (name === "hintDelay") return option ? option + " ms" : (zh ? "不显示" : "Off");
    if (name === "whitespace") return option === "none" ? (zh ? "不显示" : "Hidden") :
      option === "all" ? (zh ? "全部" : "All") : (zh ? "仅行尾" : "Trailing only");
    if (name === "boardDensity") return option === "compact" ? (zh ? "紧凑" : "Compact") :
      option === "normal" ? (zh ? "标准" : "Standard") : (zh ? "宽松" : "Relaxed");
    if (name === "csvSeparator") return option === "tab" ? (zh ? "制表符" : "Tab") :
      option === "," ? (zh ? "逗号 (,)" : "Comma (,)") : (zh ? "分号 (；)" : "Semicolon");
    if (name === "jsonIndent") return option ? option + (zh ? " 个空格" : " spaces") : (zh ? "紧凑" : "Compact");
    if (name === "historyScope") return option === "current" ? (zh ? "当前连接" : "Current") : (zh ? "全部连接" : "All connections");
    if (name === "historyStatus") return option === "all" ? (zh ? "全部" : "All") :
      option === "ok" ? (zh ? "仅成功" : "Successful") : (zh ? "仅失败" : "Failed");
    if (name === "rowHeight") return `${option} px`;
    if (name === "toastDuration") return `${Number(option) / 1000} ${zh ? "秒" : "s"}`;
    if (name === "sqlFont") return option === "default" ? "JetBrains Mono" :
      option === "system" ? (zh ? "系统等宽" : "System mono") : "Menlo / Consolas";
    if (name === "history") return option === "all" ? (zh ? "成功和失败" : "All queries") :
      option === "success" ? (zh ? "仅成功" : "Successful only") : (zh ? "不记录" : "Off");
    return String(option);
  }
  return <select id={id} aria-label={label} value={value}
    onChange={e => set(options.find(option => String(option) === e.target.value))}>
    {options.map(option => <option key={String(option)} value={String(option)}>{describe(option)}</option>)}
  </select>;
}

function PaneControl({ name, id, label }: ControlProps & { name: "sidebarWidth" | "resultHeight" | "pyOutputHeight" }) {
  const value = useApp(s => {
    if (name !== "resultHeight") return s[name];
    const tab = s.tabs.find(item => item.id === s.activeTabId);
    return tab?.kind === "query" ? tab.resultHeight ?? s.resultHeight : s.resultHeight;
  });
  const side = name === "sidebarWidth";
  const min = side ? 200 : name === "resultHeight" ? RESULT_MIN_HEIGHT : PY_OUTPUT_MIN_HEIGHT;
  const max = side ? 520 : clampPaneHeight(Infinity, min);
  const app = useApp.getState();
  const set = side ? app.setSidebarWidth : name === "resultHeight" ? app.setResultHeight : app.setPyOutputHeight;
  return <div className="pref-range">
    <input id={id} type="range" min={min} max={max} step="1" aria-label={label} value={value}
      onChange={e => set(e.target.valueAsNumber)} />
    <output htmlFor={id}>{Math.round(value)} px</output>
  </div>;
}

export function ExistingControl({ name, id, label, onAI }: ControlProps & { name: ExistingKey; onAI: () => void }) {
  const { language } = useI18n();
  const zh = language === "zh-CN";
  const theme = useApp(s => s.theme);
  const syntax = useApp(s => s.syntaxTheme);
  const inspector = useInspectorVisibility(s => s.open);
  const app = useApp.getState();
  switch (name) {
    case "theme":
      return <div role="group" aria-label={label} className="pref-themes">
        {THEMES.map(item => <button key={item.id} aria-pressed={item.id === theme}
          onClick={() => app.setTheme(item.id)}>
          <span style={{ backgroundColor: item.swatch[1], color: item.swatch[3] }}>
            {item.id === theme && <Check size={13} strokeWidth={2.5} />}
          </span>{zh ? item.zh : item.name}
        </button>)}
      </div>;
    case "language":
      return <select id={id} value={language} onChange={e => app.setLanguage(e.target.value === "en" ? "en" : "zh-CN")}>
        <option value="zh-CN">简体中文</option><option value="en">English</option>
      </select>;
    case "syntaxTheme":
      return <select id={id} value={syntax} onChange={e => {
        if (isSyntaxTheme(e.target.value)) app.setSyntaxTheme(e.target.value);
      }}>
        {SYNTAX_THEMES.map(item => <option key={item.id} value={item.id}>{zh ? item.zh : item.name}</option>)}
      </select>;
    case "inspector":
      return <Switch id={id} label={label} checked={inspector} onChange={useInspectorVisibility.getState().toggle} />;
    case "ai":
      return <button id={id} className="btn" onClick={onAI}>{zh ? "打开 AI 设置" : "AI settings"} <ArrowUpRight size={14} /></button>;
    default:
      return <PaneControl name={name} label={label} id={id} />;
  }
}
