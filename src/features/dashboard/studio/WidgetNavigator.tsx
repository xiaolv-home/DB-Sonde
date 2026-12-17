import { useState } from "react";
import { CircleAlert, EyeOff, Layers, Search } from "lucide-react";
import { PopButton } from "../../../components/StudioKit";
import type { DashboardRuntimeData, DashboardWidget } from "../domain";
import { TYPE_META } from "./catalog";

export default function WidgetNavigator({ widgets, runtime, selected, locate }: {
  widgets: DashboardWidget[];
  runtime: Record<string, DashboardRuntimeData>;
  selected: string[];
  locate: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [issues, setIssues] = useState(false);
  const failed = widgets.filter(w => runtime[w.id]?.error);
  const items = (issues && failed.length ? failed : widgets)
    .filter(w => (w.title + " " + TYPE_META[w.type].label).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return <PopButton className="btn sm st-navigator" width={286} title="按名称、类型查找组件"
    label={<><Layers size={14} />定位<span>{widgets.length}</span></>}>
    {close => <div className="st-nav-body">
      <label className="st-search"><Search size={13} /><input autoFocus placeholder="搜索组件或类型" value={search}
        onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && items.length) { locate(items[0].id); close(); }
        }} /></label>
      {failed.length > 0 && <button className="st-chip" aria-pressed={issues} onClick={() => setIssues(v => !v)}>
        {issues ? "显示全部" : "仅看失败项"} · {failed.length}
      </button>}
      <div className="st-menu-scroll">
        {items.map(w => {
          const Icon = TYPE_META[w.type].icon;
          const parent = w.parentId && widgets.find(item => item.id === w.parentId);
          return <button key={w.id} className="st-nav-item" aria-pressed={selected.includes(w.id)}
            onClick={() => { locate(w.id); close(); }}>
            <Icon size={14} /><span>{parent ? parent.title + " / " : ""}{w.title}</span>
            {runtime[w.id]?.error && <CircleAlert size={14} color="var(--red)" />}{!w.visible && <EyeOff size={13} />}
            <small>{TYPE_META[w.type].label}</small>
          </button>;
        })}
        {!items.length && <p className="st-empty">没有匹配的组件</p>}
      </div>
    </div>}
  </PopButton>;
}
