import { useWorkspaceReady } from "./WorkspaceOpening";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useViewportRange } from "./useGridWindow";
import { Activity, Braces, Database, ChevronDown, ChevronUp, Eye, Loader2, RefreshCw, Search, Table2, Upload, Workflow } from "lucide-react";
import { api } from "../lib/api";
import { useApp, type DatabaseTab, type TreeNode } from "../store/appStore";
import type { RoutineInfo, TableInfo } from "../types";
import { useI18n } from "../hooks/useI18n";
import ProcessList from "./ProcessList";

const DataImportDialog = lazy(() => import("./DataImportDialog"));
import { compareText } from "../lib/collate";

type Category = "table" | "view" | "procedure" | "function";

const categoryIcons = {
  table: Table2,
  view: Eye,
  procedure: Workflow,
  function: Braces,
};

/** Per-object-type accent color (from the design system) — brings some color
 *  to the otherwise monochrome object list. */
const categoryColor: Record<Category, string> = {
  table: "var(--c-table)",
  view: "var(--c-view)",
  procedure: "var(--c-procedure)",
  function: "var(--c-function)",
};

function isRoutine(item: TableInfo | RoutineInfo): item is RoutineInfo {
  return item.kind === "procedure" || item.kind === "function";
}

type SortKey = "name" | "kind" | "engine" | "rows" | "size";
function sortValue(item: TableInfo | RoutineInfo, key: SortKey): string | number | null {
  const routine = isRoutine(item);
  switch (key) {
    case "name":
      return item.name;
    case "kind":
      return item.kind;
    case "engine":
      return routine ? item.language ?? "" : item.engine ?? "";
    case "rows":
      return routine ? null : item.estimatedRows ?? null;
    case "size":
      return routine ? null : item.dataSize ?? null;
  }
}
function compareValues(a: string | number | null, b: string | number | null): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // nulls sort last
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return compareText(String(a), String(b));
}

function formatBytes(value?: number | null): string {
  if (value == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 10 || unit === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

export default function DatabaseBrowser({ tab, active = true }: { tab: DatabaseTab; active?: boolean }) {
  const { t } = useI18n();
  const categoryLabels: Record<Category, string> = {
    table: t("folder.tables"),
    view: t("folder.views"),
    procedure: t("folder.procedures"),
    function: t("folder.functions"),
  };
  // 成功拿到整批对象后一次替换。刷新期间不卸载表格,空结果也是有效快照。
  const [snapshot, setSnapshot] = useState<{ tables: TableInfo[]; routines: RoutineInfo[] }>();
  const tables = snapshot?.tables;
  const routines = snapshot?.routines;
  const [category, setCategory] = useState<Category | "processes">("table");
  const list = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "name", dir: "asc" });
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const kind = useApp((s) => s.meta[tab.connId]?.kind);
  const canProcesses = kind === "mysql" || kind === "mariadb" || kind === "postgres";
  const [loading, setLoading] = useState(true);
  useWorkspaceReady(!loading);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.listTables(tab.connId, tab.database, tab.schema),
      api.listRoutines(tab.connId, tab.database, tab.schema),
    ])
      .then(([nextTables, nextRoutines]) => {
        if (cancelled) return;
        setSnapshot({ tables: nextTables, routines: nextRoutines });
        setError(undefined);
      })
      .catch((reason) => !cancelled && setError(String(reason)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [tab.connId, tab.database, tab.schema, reloadKey]);

  const counts = useMemo(() => ({
    table: tables?.filter(item => item.kind === "table").length ?? 0,
    view: tables?.filter(item => item.kind === "view").length ?? 0,
    procedure: routines?.filter(item => item.kind === "procedure").length ?? 0,
    function: routines?.filter(item => item.kind === "function").length ?? 0,
  }), [tables, routines]);
  // 排序与筛选分开,搜索时不反复排序整个库。
  const sorted = useMemo(() => {
    if (!tables || !routines || category === "processes") return [];
    const source: (TableInfo | RoutineInfo)[] = category === "table" || category === "view" ? tables : routines;
    const mul = sort.dir === "asc" ? 1 : -1;
    return source.filter(item => item.kind === category)
      .sort((a, b) => compareValues(sortValue(a, sort.key), sortValue(b, sort.key)) * mul);
  }, [tables, routines, category, sort]);
  const query = search.trim().toLocaleLowerCase();
  const objects = useMemo(() => query ? sorted.filter(item =>
    [item.name, item.kind, item.comment, isRoutine(item) ? item.language : item.engine]
      .some(value => value?.toLocaleLowerCase().includes(query)),
  ) : sorted, [sorted, query]);

  const openObject = (item: TableInfo | RoutineInfo) => {
    if (isRoutine(item)) {
      useApp.getState().openRoutineTab({ key: `${tab.id}:${item.kind}:${item.name}`, label: item.name, kind: item.kind, connId: tab.connId, database: tab.database, schema: tab.schema, childKeys: [], hasChildren: false, loaded: true, loading: false, expanded: false });
      return;
    }
    const node: TreeNode = {
      key: `browser:${tab.id}:${item.kind}:${item.name}`,
      kind: item.kind === "view" ? "view" : "table",
      label: item.name,
      connId: tab.connId,
      database: tab.database,
      schema: tab.schema,
      table: item.name,
      objectInfo: item,
      childKeys: [],
      hasChildren: true,
      loaded: false,
      loading: false,
      expanded: false,
    };
    useApp.getState().openTableInspector(node);
  };

  return (
    <div className="object-workspace database-browser">
      <div className="ti-header">
        <span className="table-title-icon"><Database size={15} /></span>
        <div className="ti-title">
          <strong title={[tab.database, tab.schema].filter(Boolean).join(" / ")}>
            {tab.database}
            {tab.schema && tab.schema !== "main" ? ` / ${tab.schema}` : ""}
          </strong>
          <div className="muted">
            {t("browser.summary", {
              tables: counts.table,
              views: counts.view,
              procedures: counts.procedure,
              functions: counts.function,
            })}
          </div>
        </div>
        <div className="toolbar-spacer" />
        <button className="btn ghost sm" onClick={() => setImportOpen(true)}>
          <Upload size={13} /> {t("import.button")}
        </button>
        <button className="btn ghost sm" disabled={loading} onClick={() => setReloadKey((value) => value + 1)}>
          <RefreshCw size={13} className={loading ? "refresh-icon" : undefined} /> {t("action.refresh")}
        </button>
      </div>

      <div className="ti-tabs" aria-label={t("browser.objectTypes")}>
        {(Object.keys(categoryLabels) as Category[]).map((item) => {
          const Icon = categoryIcons[item];
          return (
            <button
              key={item}
              aria-label={categoryLabels[item]}
              title={categoryLabels[item]}
              aria-pressed={category === item}
              className={category === item ? "on" : ""}
              onClick={() => {
                setCategory(item);
                setSearch("");
              }}
            >
              <Icon size={14} style={{ color: categoryColor[item] }} />
              <span>{categoryLabels[item]}</span>
              <b>{counts[item]}</b>
            </button>
          );
        })}
        {canProcesses && (
          <button
            title={t("browser.processes")}
            aria-label={t("browser.processes")}
            aria-pressed={category === "processes"}
            className={category === "processes" ? "on" : ""}
            onClick={() => {
              setCategory("processes");
              setSearch("");
            }}
          >
            <Activity size={14} style={{ color: "var(--green)" }} />
            <span>{t("browser.processes")}</span>
          </button>
        )}
        {category !== "processes" && (
          <div className="ti-filter">
            <Search size={13} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("browser.search", { category: categoryLabels[category as Category] ?? "" })}
              aria-label={t("browser.searchAria")}
            />
          </div>
        )}
      </div>

      <section className="object-content">
        {category !== "processes" && error && snapshot && (
          <div className="object-refresh-error" role="alert">{t("browser.stale")} {error}</div>
        )}
        {category === "processes" ? (
          <ProcessList connId={tab.connId} kind={kind!} active={active} />
        ) : (
          <div ref={list} className="object-grid-wrap" key={category} aria-busy={loading}>
            {loading && !snapshot ? (
              <div className="object-state"><Loader2 size={18} className="spin" /> {t("browser.loading")}</div>
            ) : error && !snapshot ? (
              <div className="object-state error">{error}</div>
            ) : objects.length === 0 ? (
              <div className="object-state">{t("browser.empty", { category: categoryLabels[category as Category] ?? "" })}</div>
            ) : (
              <table className="object-grid browser-objects" aria-rowcount={objects.length + 1}>
                <thead>
                  <tr>
                    {([
                      ["name", t("column.name"), false],
                      ["kind", t("column.type"), false],
                      ["engine", t("column.engineLanguage"), false],
                      ["rows", t("column.estimatedRows"), true],
                      ["size", t("column.size"), true],
                    ] as [SortKey, string, boolean][]).map(([k, label, numeric]) => (
                      <th
                        key={k}
                        className={`sortable${numeric ? " numeric" : ""}${sort.key === k ? " sorted" : ""}`}
                        onClick={() => toggleSort(k)}
                      >
                        <span className="th-inner">
                          {label}
                          {sort.key === k &&
                            (sort.dir === "asc" ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
                        </span>
                      </th>
                    ))}
                    <th>{t("column.comment")}</th>
                  </tr>
                </thead>
                <ObjectRows viewport={list} objects={objects} openObject={openObject} />
              </table>
            )}
          </div>
        )}
      </section>
      {importOpen && (
        <Suspense fallback={null}>
          <DataImportDialog
            connId={tab.connId}
            database={tab.database}
            schema={tab.schema}
            onClose={() => {
              setImportOpen(false);
              setReloadKey((v) => v + 1);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

const OBJECT_ROW_HEIGHT = 30;
type BrowserObject = TableInfo | RoutineInfo;

// 独立表体只重绘可见行。完整高度交给占位行,表头保持原生吸顶与列对齐。
function ObjectRows({ viewport, objects, openObject }: {
  viewport: RefObject<HTMLDivElement | null>;
  objects: BrowserObject[];
  openObject: (item: BrowserObject) => void;
}) {
  const { t } = useI18n();
  const { rowStart, rowEnd } = useViewportRange(viewport, objects.length, OBJECT_ROW_HEIGHT);
  const start = Math.min(rowStart, objects.length);
  const end = Math.min(rowEnd, objects.length);
  return <>
    <RowSpacer count={start} />
    <tbody>
      {objects.slice(start, end).map((item, offset) => {
        const routine = isRoutine(item);
        const color = categoryColor[item.kind];
        const RowIcon = categoryIcons[item.kind];
        return (
          <tr key={item.kind + ":" + item.name} aria-rowindex={start + offset + 2}
            onDoubleClick={() => openObject(item)} className="openable" style={{ height: OBJECT_ROW_HEIGHT }}>
            <td className="object-name" title={item.name}>
              <span className="obj-name-cell">
                <RowIcon size={13} style={{ color, flex: "0 0 auto" }} /> {item.name}
              </span>
            </td>
            <td><span style={{ color }}>{t(`object.${item.kind}`)}</span></td>
            <td>{routine ? item.language ?? "—" : item.engine ?? "—"}</td>
            <td className="numeric">{!routine && item.estimatedRows != null ? item.estimatedRows.toLocaleString() : "—"}</td>
            <td className="numeric">{!routine ? formatBytes(item.dataSize) : "—"}</td>
            <td title={item.comment || undefined}>{item.comment || "—"}</td>
          </tr>
        );
      })}
    </tbody>
    <RowSpacer count={objects.length - end} />
  </>;
}

function RowSpacer({ count }: { count: number }) {
  if (!count) return null;
  return <tbody aria-hidden="true">
    <tr><td colSpan={6} className="object-spacer" style={{ height: count * OBJECT_ROW_HEIGHT }} /></tr>
  </tbody>;
}
