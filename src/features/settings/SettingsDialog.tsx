import { Check, RotateCcw, Search, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDismissTransition } from "../../hooks/useDismissTransition";
import { useI18n } from "../../hooks/useI18n";
import { getStorageProblems, subscribeStorageProblems } from "../../lib/jsonStorage";
import { defaults } from "../../lib/preferenceModel";
import { useApp } from "../../store/appStore";
import { preferencesKey, repairPreferences, updatePreferences, usePreferences } from "../../store/preferences";
import { DEFAULT_SYNTAX_THEME } from "../../store/syntaxThemes";
import { useAi } from "../ai/aiStore";
import { useInspectorVisibility } from "../dashboard/studio/inspectorVisibility";
import { categories, inCategory, labels, type Category, type SettingKey } from "./catalog";
import { ExistingControl, isLocalSetting, PreferenceControl } from "./SettingControls";
import { SettingPreview } from "./SettingPreview";
import "./settings.css";

function resetCategory(category: Category) {
  const keys = inCategory(category, "").filter(isLocalSetting);
  if (!updatePreferences(Object.fromEntries(keys.map(key => [key, defaults[key]])))) return;
  const app = useApp.getState();
  if (category === "appearance") {
    app.setTheme("dark");
    app.setLanguage("zh-CN");
  } else if (category === "sql") {
    app.setSyntaxTheme(DEFAULT_SYNTAX_THEME);
  } else if (category === "layout") {
    app.setSidebarWidth(268);
    app.setResultHeight(320);
  } else if (category === "python") {
    app.setPyOutputHeight(260);
  } else if (category === "dashboard") {
    const inspector = useInspectorVisibility.getState();
    if (!inspector.open) inspector.toggle();
  }
}

function Row({ name, zh, onAI }: { name: SettingKey; zh: boolean; onAI: () => void }) {
  const changed = usePreferences(p => isLocalSetting(name) && p[name] !== defaults[name]);
  const label = labels[name][zh ? 1 : 2];
  const hint = labels[name][zh ? 3 : 4];
  const id = "pref-" + name;
  return <div className="pref-row" data-setting={name}>
    <div>
      <div className="pref-label">
        <label htmlFor={id}>{label}</label>
        {changed && isLocalSetting(name) && name !== "history" && name !== "aiSampleRows" &&
          <button className="pref-reset" aria-label={zh ? "恢复默认值 " + label : "Reset " + label}
            title={zh ? "恢复此项默认值" : "Reset to default"}
            onClick={() => updatePreferences({ [name]: defaults[name] })}><RotateCcw size={13} /></button>}
      </div>
      {hint && <div className="pref-hint">{hint}</div>}
    </div>
    {isLocalSetting(name)
      ? <PreferenceControl name={name} id={id} label={label} />
      : <ExistingControl name={name} id={id} label={label} onAI={onAI} />}
  </div>;
}

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const zh = useI18n().language === "zh-CN";
  const { ref, closing, dismiss } = useDismissTransition<HTMLDialogElement>(onClose);
  const [current, setCurrent] = useState<Category>("appearance");
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const issues = useSyncExternalStore(subscribeStorageProblems, getStorageProblems);
  const damaged = issues.some(issue => issue.key === preferencesKey && issue.kind === "read");
  const searching = !!search.trim();
  const groups = categories.filter(group => searching || group.id === current)
    .map(group => ({ ...group, items: inCategory(group.id, search) }))
    .filter(group => group.items.length > 0);

  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, [ref]);
  useLayoutEffect(() => { body.current?.scrollTo(0, 0); }, [current, search]);

  function openAI() {
    onClose();
    useAi.getState().openPanel();
    useAi.getState().openSettings();
  }

  return <dialog className="pref-dialog" ref={ref} inert={closing} aria-labelledby="pref-title"
    onKeyDown={e => {
      e.stopPropagation();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchBox.current?.select();
      }
    }}
    onCancel={e => {
      e.preventDefault();
      if (confirm) setConfirm(false);
      else if (search) setSearch("");
      else dismiss();
    }}>
    <header>
      <h2 id="pref-title">{zh ? "设置" : "Settings"}</h2>
      <div className="pref-search">
        <Search size={14} />
        <input ref={searchBox} type="search" autoComplete="off" spellCheck={false} value={search}
          aria-label={zh ? "搜索设置" : "Search settings"} placeholder={zh ? "搜索设置" : "Search settings"}
          onChange={e => { setConfirm(false); setSearch(e.target.value); }} />
      </div>
      <button className="icon-btn" aria-label={zh ? "关闭" : "Close"} onClick={dismiss}><X size={17} /></button>
    </header>
    <div className="pref-main">
      <nav aria-label={zh ? "设置分类" : "Categories"}>
        {categories.map(({ id, zh: title, en, icon: Icon }) =>
          <button key={id} data-category={id} aria-current={!searching && id === current ? "page" : undefined}
            onClick={() => { setSearch(""); setConfirm(false); setCurrent(id); }}>
            <Icon size={16} />{zh ? title : en}
          </button>)}
      </nav>
      <div ref={body} className="pref-scroll">
        {damaged && <div className="pref-repair" role="alert">
          <span>{zh ? "部分设置无法读取。已保留有效选项，修复前暂停写入。" :
            "Some settings could not be read. Valid options are retained. Repair to resume saving."}</span>
          <button className="btn" onClick={repairPreferences}>{zh ? "备份并修复" : "Back up and repair"}</button>
        </div>}
        {!groups.length && <p role="status">{zh ? "没有匹配的设置" : "No settings found"}</p>}
        <div inert={damaged}>
          {groups.map(group => <section key={group.id}>
            <div className="pref-section-title">
              <h3>{zh ? group.zh : group.en}</h3>
              {!searching && current === "appearance" && <button className="pref-link"
                onClick={() => updatePreferences({ uiSize: 13, dataSize: 13, sqlSize: 16.5, pySize: 14, pyOutputSize: 12.5 })}>
                {zh ? "恢复全部原字号" : "All original sizes"}
              </button>}
            </div>
            {!searching && <SettingPreview category={current} zh={zh} />}
            {group.items.map(name => <Row key={name} name={name} zh={zh} onAI={openAI} />)}
          </section>)}
        </div>
      </div>
    </div>
    <footer>
      {damaged ? <>
        <span role="alert">{zh ? "原始设置已保留" : "Original settings retained"}</span>
        <button className="btn primary" onClick={dismiss}>{zh ? "关闭" : "Close"}</button>
      </> : confirm ? <>
        <span>{current === "history"
          ? (zh ? "恢复记录全部 SQL，AI 选区上限恢复为 50 行？" : "Log all SQL and reset the AI selection limit to 50 rows?")
          : (zh ? "恢复本页的默认设置？" : "Restore defaults on this page?")}</span>
        <button className="btn" onClick={() => setConfirm(false)}>{zh ? "取消" : "Cancel"}</button>
        <button className="btn primary" onClick={() => { resetCategory(current); setConfirm(false); }}>{zh ? "恢复" : "Restore"}</button>
      </> : <>
        {!searching && <button className="pref-link" onClick={() => setConfirm(true)}>
          <RotateCcw size={13} />{zh ? "恢复本页默认" : "Reset page"}
        </button>}
        {issues.some(issue => issue.kind === "write") ?
          <span role="alert">{zh ? "有更改未保存" : "Some changes could not be saved"}</span> :
          <span><Check size={14} />{zh ? "更改自动保存到本机" : "Saved automatically on this device"}</span>}
        <button className="btn primary" onClick={dismiss}>{zh ? "完成" : "Done"}</button>
      </>}
    </footer>
  </dialog>;
}
