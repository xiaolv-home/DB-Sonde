import { useDismissTransition } from "../hooks/useDismissTransition";
import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Copy,
  Database,
  FilePlus2,
  History,
  Replace,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useI18n } from "../hooks/useI18n";
import { tryWriteClipboardText } from "../lib/clipboard";
import {
  clearQueryHistory,
  filterQueryHistory,
  loadQueryHistory,
  removeQueryHistoryEntry,
  subscribeQueryHistory,
  type QueryHistoryEntry,
} from "../lib/queryHistory";
import { useApp } from "../store/appStore";
import { useConfirm } from "./useConfirm";

interface Props {
  currentConnId?: string;
  currentTabId?: string;
  onClose: () => void;
}

function formatHistoryTime(ts: number, t: ReturnType<typeof useI18n>["t"]): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t("history.now");
  if (diffSec < 3600) return t("history.minutes", { count: Math.floor(diffSec / 60) });
  const d = new Date(ts);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${t("history.today")} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function QueryHistoryDialog({ currentConnId, currentTabId, onClose }: Props) {
  const { ref, closing, dismiss } = useDismissTransition(onClose);
  const { t } = useI18n();
  const [entries, setEntries] = useState<QueryHistoryEntry[]>([]);
  const [query, setQuery] = useState("");
  const [connScope, setConnScope] = useState<"all" | "current">("all");
  const [status, setStatus] = useState<"all" | "ok" | "error">("all");
  const historyWarning = () => useApp.getState().showToast({ kind: "warn", text: t("history.failure") });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { askConfirm, confirmDialog } = useConfirm();

  useEffect(() => {
    let alive = true;
    void loadQueryHistory().then((loaded) => {
      if (!alive) return;
      setEntries(loaded);
      if (loaded.length > 0) setSelectedId((prev) => prev ?? loaded[0].id);
    }).catch(() => { if (alive) useApp.getState().showToast({ kind: "warn", text: t("history.failure") }); });
    const unsub = subscribeQueryHistory((next) => {
      setEntries(next);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [t]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);

  const filtered = useMemo(
    () =>
      filterQueryHistory(entries, {
        query,
        connId: connScope === "current" && currentConnId ? currentConnId : "",
        status,
      }),
    [entries, query, connScope, currentConnId, status],
  );

  const selected = useMemo(
    () => filtered.find((e) => e.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  const fillIntoCurrentTab = (entry: QueryHistoryEntry) => {
    const state = useApp.getState();
    const tab = currentTabId ? state.tabs.find((item) => item.id === currentTabId) : undefined;
    if (tab && tab.kind === "query") {
      state.updateSql(tab.id, entry.sql);
      if (entry.database && tab.connId === entry.connId && state.autocommit[tab.connId] !== false && !tab.running) {
        state.setTabDatabase(tab.id, entry.database);
      }
      state.setActiveTab(tab.id);
      state.showToast({ kind: "success", text: t("history.filled") });
      onClose();
      return;
    }
    openAsNewTab(entry);
  };

  const openAsNewTab = (entry: QueryHistoryEntry) => {
    const state = useApp.getState();
    const targetConn = state.connections.some((c) => c.id === entry.connId)
      ? entry.connId
      : currentConnId ?? state.connections[0]?.id ?? "";
    if (!targetConn) {
      state.showToast({ kind: "warn", text: t("query.addConnectionFirst") });
      return;
    }
    state.openQueryTab({
      connId: targetConn,
      database: entry.database,
      sql: entry.sql,
      title: t("query.title"),
    });
    onClose();
  };

  const copySql = async (sql: string) => {
    const ok = await tryWriteClipboardText(sql);
    useApp.getState().showToast(
      ok ? { kind: "success", text: t("history.copied") } : { kind: "error", text: t("history.copyFailed") },
    );
  };

  const handleClearAll = async () => {
    if (!(await askConfirm(t("query.historyClearConfirm"), t("query.historyClear"), t("export.clear")))) return;
    try { await clearQueryHistory(); setSelectedId(null); }
    catch { historyWarning(); }
  };

  return (
    <div ref={ref} inert={closing} className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && dismiss()}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("query.historyTitle")}
        style={{ width: "min(960px, 92vw)", maxWidth: 960, height: "min(680px, 86vh)", display: "flex", flexDirection: "column" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head" style={{ gap: 10 }}>
          <History size={16} style={{ color: "var(--accent)" }} />
          <h3>{t("query.historyTitle")}</h3>
          <span className="muted" style={{ fontSize: 12 }}>
            {filtered.length} / {entries.length}
          </span>
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            {entries.length > 0 && (
              <button className="btn sm ghost" onClick={() => void handleClearAll()} title={t("query.historyClear")}>
                <Trash2 size={13} /> {t("query.historyClear")}
              </button>
            )}
            <button className="icon-btn" aria-label={t("action.close")} onClick={dismiss}>
              <X size={18} />
            </button>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            gap: 8,
            padding: "10px 16px",
            borderBottom: "1px solid var(--border)",
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <div style={{ position: "relative", flex: "1 1 240px", display: "flex", alignItems: "center" }}>
            <Search size={14} style={{ position: "absolute", left: 10, color: "var(--text-3)", pointerEvents: "none" }} />
            <input
              className="input"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("query.historySearch")}
              style={{ paddingLeft: 32, width: "100%" }}
            />
            {query && (
              <button
                className="icon-btn xs"
                style={{ position: "absolute", right: 6 }}
                onClick={() => setQuery("")}
                title={t("history.clearSearch")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          {currentConnId && (
            <select
              className="select"
              style={{ width: "auto", minWidth: 124 }}
              value={connScope}
              onChange={(e) => setConnScope(e.target.value as "all" | "current")}
            >
              <option value="all">{t("query.historyAllConns")}</option>
              <option value="current">{t("query.historyCurrentConn")}</option>
            </select>
          )}
          <select
            className="select"
            style={{ width: "auto", minWidth: 112 }}
            value={status}
            onChange={(e) => setStatus(e.target.value as "all" | "ok" | "error")}
          >
            <option value="all">{t("query.historyStatusAll")}</option>
            <option value="ok">{t("query.historyStatusOk")}</option>
            <option value="error">{t("query.historyStatusErr")}</option>
          </select>
        </div>

        {entries.length === 0 ? (
          <div className="object-state" style={{ flex: 1 }}>
            <History size={26} style={{ color: "var(--text-3)" }} />
            <span>{t("query.historyEmpty")}</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="object-state" style={{ flex: 1 }}>
            <span>{t("query.historyNoMatch")}</span>
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "minmax(280px, 380px) 1fr" }}>
            <div style={{ overflowY: "auto", borderRight: "1px solid var(--border)", padding: 6, display: "flex", flexDirection: "column", gap: 3 }}>
              {filtered.map((item) => {
                const active = selected?.id === item.id;
                const preview = item.sql.replace(/\s+/g, " ").slice(0, 110);
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    onDoubleClick={() => fillIntoCurrentTab(item)}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 8,
                      cursor: "pointer",
                      background: active ? "var(--accent-soft)" : "transparent",
                      border: active ? "1px solid color-mix(in srgb, var(--accent) 35%, transparent)" : "1px solid transparent",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--text-3)" }}>
                      {item.status === "ok" ? (
                        <CheckCircle2 size={12} style={{ color: "var(--green)", flex: "0 0 auto" }} />
                      ) : (
                        <XCircle size={12} style={{ color: "var(--red)", flex: "0 0 auto" }} />
                      )}
                      <span style={{ color: "var(--text-2)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.connName}
                        {item.database ? ` · ${item.database}` : ""}
                      </span>
                      <span style={{ marginLeft: "auto", flex: "0 0 auto" }}>{formatHistoryTime(item.executedAt, t)}</span>
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 12,
                        color: "var(--text)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {preview}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "var(--text-3)" }}>
                      <span>
                        <Clock size={10} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                        {item.elapsedMs} ms
                      </span>
                      {item.rowCount !== null && <span>{t("history.rows", { count: item.rowCount.toLocaleString() })}</span>}
                      {item.status === "error" && <span style={{ color: "var(--red)" }}>{t("query.historyStatusErr")}</span>}
                    </div>
                  </div>
                );
              })}
            </div>

            {selected && (
              <div style={{ display: "flex", flexDirection: "column", minHeight: 0, padding: 14, gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                  <span className="conn-pill">
                    <Database size={12} />
                    {selected.connName}
                    {selected.database ? ` / ${selected.database}` : ""}
                  </span>
                  <span className="muted">{formatHistoryTime(selected.executedAt, t)}</span>
                  <span className="muted">· {selected.elapsedMs} ms</span>
                  {selected.rowCount !== null && <span className="muted">· {t("history.rows", { count: selected.rowCount.toLocaleString() })}</span>}
                  <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                    <button
                      className="btn sm ghost"
                      title={t("history.remove")}
                      onClick={() => void removeQueryHistoryEntry(selected.id).catch(historyWarning)}
                    >
                      <Trash2 size={13} />
                    </button>
                    <button className="btn sm" onClick={() => void copySql(selected.sql)}>
                      <Copy size={13} /> {t("history.copy")}
                    </button>
                    <button className="btn sm" onClick={() => openAsNewTab(selected)}>
                      <FilePlus2 size={13} /> {t("query.historyOpenNew")}
                    </button>
                    {currentTabId && (
                      <button className="btn sm primary" onClick={() => fillIntoCurrentTab(selected)}>
                        <Replace size={13} /> {t("query.historyFillCurrent")}
                      </button>
                    )}
                  </div>
                </div>

                <pre
                  className="mono"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    margin: 0,
                    padding: 12,
                    borderRadius: 8,
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    overflow: "auto",
                    fontSize: 12.5,
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    userSelect: "text",
                  }}
                >
                  {selected.sql}
                </pre>

                {selected.error && (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: 8,
                      background: "color-mix(in srgb, var(--red) 10%, var(--surface-2))",
                      border: "1px solid color-mix(in srgb, var(--red) 30%, var(--border))",
                      color: "var(--red)",
                      fontSize: 12,
                      maxHeight: 110,
                      overflow: "auto",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {selected.error}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {confirmDialog}
      </div>
    </div>
  );
}
