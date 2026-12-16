import {
  Code2,
  Database,
  FileCode2,
  LayoutDashboard,
  ListTree,
  Loader2,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Table2,
  X
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../hooks/useI18n";
import { useViewportFit } from "../hooks/useViewportFit";
import { isUnsavedTab } from "../lib/workspaceSession";
import { useApp } from "../store/appStore";

export default function WorkspaceTabBar() {
  const { t } = useI18n();
  const tabs = useApp((s) => s.tabs);
  const savedQueries = useApp(s => s.savedQueries);
  const dirtyTabs = useApp(s => s.dirtyTabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number; } | null>(null);
  const menuFit = useViewportFit(menu);
  const [renaming, setRenaming] = useState<{ tabId: string; value: string; } | null>(null);

  const tabbar = useRef<HTMLDivElement>(null);

  // 侧栏打开标签和改变面板宽度都可能把当前页挤出视口。只滚动标签栏,不抢正文焦点。
  useLayoutEffect(() => {
    const bar = tabbar.current;
    const active = bar?.querySelector<HTMLElement>(".qtab.active");
    if (!bar || !active) return;
    const reveal = () => {
      const { left, right } = bar.getBoundingClientRect();
      const box = active.getBoundingClientRect();
      if (box.left < left || box.width > right - left) bar.scrollLeft += box.left - left;
      else if (box.right > right) bar.scrollLeft += box.right - right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    observer.observe(active);
    return () => observer.disconnect();
  }, [activeTabId]);

  const startRename = (tabId: string, current: string) => {
    setMenu(null);
    setRenaming({ tabId, value: current });
  };
  const commitRename = () => {
    if (renaming) useApp.getState().renameTab(renaming.tabId, renaming.value);
    setRenaming(null);
  };

  const activateFromKeyboard = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    let target = index;
    if (e.key === "ArrowLeft") target = (index + tabs.length - 1) % tabs.length;
    else if (e.key === "ArrowRight") target = (index + 1) % tabs.length;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = tabs.length - 1;
    else return;

    e.preventDefault();
    const tab = tabs[target];
    useApp.getState().setActiveTab(tab.id);
    document.getElementById(`open-tab-${tab.id}`)?.focus({ preventScroll: true });
  };

  return (
    <div className="tabbar" ref={tabbar}>
      <div className="tabbar-track">
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className={`qtab ${tab.id === activeTabId ? "active" : ""}`}
            draggable={renaming?.tabId !== tab.id}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/tab", tab.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("text/tab")) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = e.dataTransfer.getData("text/tab");
              if (from) useApp.getState().reorderTabs(from, tab.id);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                useApp.getState().closeTab(tab.id);
              }
            }}
            onContextMenu={(e) => {
              if (tab.kind !== "query") return;
              e.preventDefault();
              setMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
            }}
          >
            {renaming?.tabId === tab.id ? (
              <input
                className="qt-rename"
                autoFocus
                value={renaming.value}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => setRenaming({ tabId: tab.id, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  else if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={commitRename}
              />
            ) : (
              <button
                type="button"
                className="qt-main"
                id={`open-tab-${tab.id}`}
                title={tab.title}
                aria-current={tab.id === activeTabId ? "page" : undefined}
                tabIndex={tab.id === activeTabId ? 0 : -1}
                onClick={() => useApp.getState().setActiveTab(tab.id)}
                onKeyDown={(e) => activateFromKeyboard(e, index)}
                onDoubleClick={() => { if (tab.kind === "query") startRename(tab.id, tab.title); }}
              >
                {(tab.kind === "query" || tab.kind === "routine") && tab.running ? <Loader2 size={13} className="spin" /> : tab.kind === "routine" ? (<Code2 size={13} />) : tab.kind === "database" ? (
                  <Database size={13} style={{ color: "var(--text-3)", flex: "0 0 auto" }} />
                ) : tab.kind === "table" ? (
                  <ListTree size={13} style={{ color: "var(--text-3)", flex: "0 0 auto" }} />
                ) : tab.kind === "analysis" ? (
                  <Sparkles size={13} style={{ color: "var(--accent)", flex: "0 0 auto" }} />
                ) : tab.kind === "dashboard" ? (
                  <LayoutDashboard size={13} style={{ color: "var(--accent)", flex: "0 0 auto" }} />
                ) : tab.kind === "python" ? (
                  <Code2 size={13} style={{ color: "var(--amber)", flex: "0 0 auto" }} />
                ) : tab.kind === "query" && tab.savedId ? (
                  <FileCode2 size={13} style={{ color: "var(--accent)", flex: "0 0 auto" }} />
                ) : (
                  <Table2 size={13} style={{ color: "var(--text-3)", flex: "0 0 auto" }} />
                )}
                <span className="qt-title">{tab.title}</span>
                {isUnsavedTab(tab, { savedQueries, dirtyTabs }) && <span className="tab-unsaved" title="未保存" aria-label="未保存" />}
              </button>
            )}
            <button
              type="button"
              aria-label={`${t("action.close")} ${tab.title}`}
              tabIndex={tab.id === activeTabId ? 0 : -1}
              onMouseDown={(e) => e.stopPropagation()}
              className="qt-close"
              onClick={(e) => {
                e.stopPropagation();
                useApp.getState().closeTab(tab.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}
        {tabs.length > 0 && (
          <button
            type="button"
            className="new-tab"
            title={t("action.newQuery")}
            onClick={() => {
              const s = useApp.getState();
              const connId = s.tabs.find((t) => t.id === s.activeTabId)?.connId;
              const first = connId ?? Object.keys(s.meta)[0] ?? s.connections[0]?.id;
              if (first) {
                const current = s.tabs.find((t) => t.id === s.activeTabId);
                s.openQueryTab({ connId: first, database: current?.database, title: t("query.title") });
              }
              else s.showToast({ kind: "info", text: t("query.addConnectionFirst") });
            }}
          >
            <Plus size={16} />
          </button>
        )}
      </div>

      {menu &&
        (() => {
          const tab = tabs.find((x) => x.id === menu.tabId);
          if (!tab || tab.kind !== "query") return null;
          return (
            <>
              <div
                className="ctx-backdrop"
                onMouseDown={() => setMenu(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu(null);
                }}
              />
              <div className="ctx-menu" ref={menuFit.ref} style={menuFit.style}>
                <button type="button" className="ctx-item" onClick={() => startRename(tab.id, tab.title)}>
                  <Pencil size={14} /> 重命名
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    useApp.getState().saveTab(tab.id);
                    setMenu(null);
                  }}
                >
                  <Save size={14} /> 保存{tab.savedId ? "" : "为脚本"}
                </button>
                <div className="ctx-sep" />
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    useApp.getState().closeTab(tab.id);
                    setMenu(null);
                  }}
                >
                  <X size={14} /> 关闭
                </button>
              </div>
            </>
          );
        })()}
    </div>
  );
}

