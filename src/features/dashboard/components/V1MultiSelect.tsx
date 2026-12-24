import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, X } from "lucide-react";

const PAGE = 80;

interface Props {
  ariaLabel: string;
  options: string[];
  fallback?: () => string[];
  sourceKey?: object;
  loading?: boolean;
  failed?: boolean;
  truncated?: boolean;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  searchable?: boolean;
  onOpen?: () => void;
}

export default function V1MultiSelect({ ariaLabel, options, fallback, sourceKey, values, onChange, placeholder = "请选择", searchable = false, onOpen, loading, failed, truncated }: Props) {
  const [sample, setSample] = useState<{ source?: object; values: string[] }>();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 220, maxHeight: 360 });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /* 菜单是 position:fixed 挂在 body 上的,所以得自己算放不放得下。
     以前只写 top = 触发器底边 + 5,触发器要是在窗口下半截(锁定数据范围就在左栏最底下),
     菜单直接垂到窗口外面 —— 列表是能滚,可滚到的部分在屏幕以下,看上去就是"后面几项没了"。
     下面放不下就翻到上面去,高度再按实际空隙收一下。 */
  const place = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(220, rect.width);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const gap = 5;
    const margin = 8;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    // 上面明显更宽敞才翻,否则宁可留在下面 —— 菜单老在触发器上下跳更难用。
    const flip = below < 180 && above > below;
    const maxHeight = Math.max(120, Math.min(360, flip ? above : below));
    setPosition({ top: flip ? Math.max(margin, rect.top - gap - maxHeight) : rect.bottom + gap, left, width, maxHeight });
  };
  /* useLayoutEffect:画完再挪的话,菜单会先在左上角闪一帧。 */
  useLayoutEffect(() => {
    if (!open) return;
    place();
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const dismiss = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { document.removeEventListener("keydown", dismiss); document.removeEventListener("mousedown", close); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open]);

  const term = query.trim().toLowerCase();
  const choices = loading && !options.length && sample && sample.source === sourceKey ? sample.values : options;
  const filtered = open && term ? choices.filter(option => option.toLowerCase().includes(term)) : choices;
  const toggle = (value: string) => onChange(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  /* onOpen 会去查候选值(里面 setState),不能放在 setOpen 的 updater 里 ——
     那个函数 React 在渲染期间调,渲染里改别的组件的 state 会报
     "Cannot update a component while rendering a different component"。 */
  const toggleOpen = () => {
    if (!open) {
      setQuery("");
      setSample({ source: sourceKey, values: options.length ? options : fallback?.() ?? [] });
      setLimit(PAGE);
      onOpen?.();
    }
    setOpen((value) => !value);
  };
  return (
    <div ref={rootRef} className={`dash-v1-multi ${open ? "open" : ""}`}>
      <div className="dash-v1-multi-trigger" role="combobox" aria-label={ariaLabel} aria-expanded={open} tabIndex={0} onMouseEnter={onOpen} onFocus={onOpen} onClick={toggleOpen} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleOpen(); } }}>
        <div className="dash-v1-multi-values">
          {values.length === 0 && <span className="placeholder">{placeholder}</span>}
          {values.map((value) => <span className="dash-v1-multi-chip" key={value}>{value}<button title="移除" onClick={(event) => { event.stopPropagation(); toggle(value); }}><X size={11} /></button></span>)}
        </div>
        <ChevronDown className="dash-v1-multi-chevron" size={14} />
      </div>
      {open && createPortal(
        <div ref={menuRef} className="dash-v1-multi-menu" style={position}>
          {(searchable || query) && <label className="dash-v1-multi-search"><Search size={13} />
            <input autoFocus placeholder={loading || truncated ? "搜索或输入完整值后回车" : "搜索选项"}
              value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                const typed = query.trim();
                if (!typed || typed.includes("\u0001")) return;
                const match = filtered.find(v => v === typed) ?? (!loading && !truncated && filtered.length === 1 ? filtered[0] : undefined);
                const next = match ?? (loading || truncated || failed ? typed : undefined);
                if (next && !values.includes(next)) onChange([...values, next]);
                if (next) setQuery("");
              }} /></label>}
          <div className="dash-v1-multi-options" aria-busy={loading} onScroll={({ currentTarget: el }) => {
            if (limit < filtered.length && el.scrollHeight - el.scrollTop - el.clientHeight < 160) setLimit(n => n + PAGE);
          }}>
            {loading ? !filtered.length && <div className="dash-v1-multi-empty" role="status">正在加载{ariaLabel}…</div>
              : failed ? <button type="button" onClick={onOpen}>加载失败，点击重试</button>
              : filtered.length === 0 && <div className="dash-v1-multi-empty">{term ? "没有匹配项" : "无可选项"}</div>}
            {filtered.slice(0, limit).map(option => {
              const selected = values.includes(option);
              return <button type="button" className={selected ? "selected" : ""} key={option} onClick={() => toggle(option)}><span>{option}</span>{selected && <Check size={14} />}</button>;
            })}
            {loading && filtered.length > 0 && <div className="dash-v1-multi-empty" role="status">正在补全选项…</div>}
            {truncated && limit >= filtered.length && <div className="dash-v1-multi-empty">仅列出前 {options.length} 个选项</div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
