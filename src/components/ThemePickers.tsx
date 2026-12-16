import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Palette, SunMoon } from "lucide-react";
import { useApp } from "../store/appStore";
import { useI18n } from "../hooks/useI18n";
import { SYNTAX_THEMES } from "../store/syntaxThemes";
import { THEMES } from "../store/themes";

type PaletteItem = { id: string; name: string; hint: string; swatch: readonly string[] };

/** 工具栏上的色板下拉:界面主题和代码配色长得一样,只有内容不同。 */
function PalettePicker({ icon, title, items, current, onPick }: {
  icon: ReactNode;
  title: string;
  items: PaletteItem[];
  current: string;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useLayoutEffect(() => {
    if (open) listRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!hostRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (!options.length) return;
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % options.length;
    else if (event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    options[next]?.focus();
  };

  return (
    <div
      className="syntax-picker"
      ref={hostRef}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        className="icon-btn"
        title={title}
        aria-label={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon}
      </button>
      {open && (
        <div className="syntax-menu" id={listId} ref={listRef} role="listbox" aria-label={title} onKeyDown={handleKeys}>
          <div className="syntax-menu-title">{title}</div>
          {items.map((item) => (
            <button
              key={item.id}
              role="option"
              tabIndex={-1}
              aria-selected={item.id === current}
              className={"syntax-item" + (item.id === current ? " is-active" : "")}
              onClick={() => { onPick(item.id); close(); }}
            >
              <span className="syntax-swatch" aria-hidden="true">
                {item.swatch.map((c) => <i key={c} style={{ background: c }} />)}
              </span>
              <span className="syntax-text">
                <span className="syntax-name">{item.name}</span>
                <span className="syntax-hint">{item.hint}</span>
              </span>
              {item.id === current && <Check size={14} className="syntax-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 界面主题:墨 / 霜 / 纸。 */
export function ThemePicker() {
  const { t, language } = useI18n();
  const current = useApp((s) => s.theme);
  const zh = language === "zh-CN";
  return (
    <PalettePicker
      icon={<SunMoon size={17} />}
      title={t("toolbar.theme")}
      current={current}
      items={THEMES.map((theme) => ({ id: theme.id, name: zh ? theme.zh : theme.name, hint: zh ? theme.zhHint : theme.hint, swatch: theme.swatch }))}
      onPick={(id) => useApp.getState().setTheme(id as (typeof THEMES)[number]["id"])}
    />
  );
}

/** 代码配色:只换 SQL 编辑器的语法着色,不动界面。 */
export function SyntaxThemePicker() {
  const { t, language } = useI18n();
  const current = useApp((s) => s.syntaxTheme);
  return (
    <PalettePicker
      icon={<Palette size={17} />}
      title={t("toolbar.syntaxTheme")}
      current={current}
      items={SYNTAX_THEMES.map((theme) => ({ id: theme.id, name: language === "zh-CN" ? theme.zh : theme.name, hint: theme.hint, swatch: theme.swatch }))}
      onPick={(id) => useApp.getState().setSyntaxTheme(id as (typeof SYNTAX_THEMES)[number]["id"])}
    />
  );
}
