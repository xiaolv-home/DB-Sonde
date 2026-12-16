import FilesPanel from "./SidebarFiles";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  Plus,
  Sparkles,
  Database as DbIcon,
  Plug,
  Unplug,
  SquarePen,
  Trash2,
  SquareTerminal,
  RefreshCw,
  Copy,
  TableProperties,
  Eye,
  EyeOff,
  Code2,
  Files,
  LayoutDashboard,
  X,
  Radar,
  Upload,
} from "lucide-react";
import { useApp, type TreeNode, type WorkspaceTab } from "../store/appStore";
import { useAi } from "../features/ai/aiStore";
import { openEntity360 } from "../features/entity/Entity360";
import DeleteObjectDialog from "./DeleteObjectDialog";

const DataImportDialog = lazy(() => import("./DataImportDialog"));
const QueryHistoryDialog = lazy(() => import("./QueryHistoryDialog"));
import { useConfirm } from "./useConfirm";
import SidebarBody, { type Section } from "./SidebarBody";
import { useI18n } from "../hooks/useI18n";
import { useViewportFit } from "../hooks/useViewportFit";

interface MenuState {
  x: number;
  y: number;
  node: TreeNode;
}

interface MenuItem {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  sep?: boolean;
}

const SECTION_KEY = "sonde.sidebarSection.v1";

const tabIcon = (tab: WorkspaceTab) => {
  switch (tab.kind) {
    case "routine": return <Code2 size={14} />;
    case "query":
      return <SquareTerminal size={14} />;
    case "database":
      return <DbIcon size={14} />;
    case "table":
      return <TableProperties size={14} />;
    case "dashboard":
      return <LayoutDashboard size={14} />;
  }
};

/** The list of currently-open editors (query / table / dashboard tabs). */
function EditorList() {
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  if (tabs.length === 0) {
    return <div className="side-empty">还没有打开的编辑器。双击表或新建查询即可。</div>;
  }
  return (
    <div className="editor-list">
      {tabs.map((tab) => (
        <div
          key={tab.id}
          className={`el-row ${activeTabId === tab.id ? "on" : ""}`}
          title={`${tab.title}${tab.connName ? ` · ${tab.connName}` : ""}`}
          onClick={() => useApp.getState().setActiveTab(tab.id)}
        >
          <span className="el-icon">{tabIcon(tab)}</span>
          <span className="el-name">{tab.title}</span>
          {tab.connName && <span className="el-conn">{tab.connName}</span>}
          <button
            className="el-close"
            title="关闭"
            onClick={(e) => {
              e.stopPropagation();
              useApp.getState().closeTab(tab.id);
            }}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

export default function Sidebar() {
  const { t } = useI18n();
  const hasConnections = useApp((s) => Object.keys(s.meta).length > 0);
  const [refreshing, setRefreshing] = useState(false);
  const connections = useApp((s) => s.connections);
  const savedQueries = useApp((s) => s.savedQueries);
  const tabCount = useApp((s) => s.tabs.length);
  const hiddenCount = useApp((s) => s.hiddenKeys.length);
  const showHidden = useApp((s) => s.showHidden);
  const [deleteNode, setDeleteNode] = useState<TreeNode | null>(null);
  const [importTarget, setImportTarget] = useState<{ connId: string; database: string; schema?: string; initialTable?: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { askConfirm, confirmDialog } = useConfirm();
  /* 删连接会连同保存的密码一起删掉,撤不回;手动提交模式下断开,没提交的修改会随连接一起回滚。
     这两下原来点了就生效,右键菜单里点偏一行就没了。 */
  const removeConnection = async (connId: string, name: string) => {
    setMenu(null);
    if (!(await askConfirm(`删除连接「${name}」?保存的密码会一起删除,不能撤销。`, "删除连接", "删除"))) return;
    void useApp.getState().deleteConnection(connId).catch((e) => useApp.getState().showToast({ kind: "error", text: String(e) }));
  };
  const disconnectConnection = async (connId: string, name: string) => {
    setMenu(null);
    if (useApp.getState().autocommit[connId] === false
      && !(await askConfirm(`「${name}」正处于手动提交模式,断开会回滚所有还没提交的修改。`, "断开连接", "回滚并断开"))) return;
    void useApp.getState().disconnect(connId).catch((e) => useApp.getState().showToast({ kind: "error", text: String(e) }));
  };
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuFit = useViewportFit(menu);
  const [section, setSection] = useState<Section>(
    () => (localStorage.getItem(SECTION_KEY) as Section) || "conn",
  );
  const body = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<Section, number>>({ conn: 0, editor: 0, files: 0 });
  const changeSection = (s: Section) => {
    if (section === s) return;
    scrollPositions.current[section] = body.current?.scrollTop ?? 0;
    setSection(s);
    try {
      localStorage.setItem(SECTION_KEY, s);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, []);

  const openContext = useCallback((node: TreeNode, e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, node });
  }, []);

  const buildItems = (node: TreeNode): MenuItem[] => {
    const s = useApp.getState();
    const connected = !!s.meta[node.connId];
    const cfg = s.connections.find((c) => c.id === node.connId);
    const hidden = s.hiddenKeys.includes(node.key);
    const hideItem: MenuItem = {
      sep: true,
      label: hidden ? "取消隐藏" : "隐藏",
      icon: hidden ? <Eye size={15} /> : <EyeOff size={15} />,
      onClick: () => {
        s.setNodeHidden(node.key, !hidden);
        setMenu(null);
      },
    };

    const deleteLabel: Partial<Record<TreeNode["kind"], string>> = { database: "删除库…", table: "删除表…", view: "删除视图…", procedure: "删除存储过程…", function: "删除函数…" };
    const deleteItem: MenuItem = { sep: true, danger: true, label: deleteLabel[node.kind] ?? "删除…", icon: <Trash2 size={15}/>, onClick: () => { setMenu(null); setDeleteNode(node); } };
    // ClickHouse 的函数是全局的,不挂在库下面,不从这里删
    const canDropRoutine = cfg?.kind !== "clickhouse";
    const canDropDatabase = node.kind === "database" && ["mysql", "mariadb", "postgres", "clickhouse"].includes(cfg?.kind ?? "");

    const newQuery = (sql = "") => {
      s.openQueryTab({
        connId: node.connId,
        database: node.database,
        sql,
        title: t("query.title"),
      });
      setMenu(null);
    };
    const copy = (text: string) => {
      navigator.clipboard?.writeText(text);
      setMenu(null);
    };

    switch (node.kind) {
      case "connection":
        return connected
          ? [
              { label: t("action.newQuery"), icon: <SquareTerminal size={15} />, onClick: () => newQuery() },
              {
                label: t("action.disconnect"),
                icon: <Unplug size={15} />,
                onClick: () => void disconnectConnection(node.connId, cfg?.name ?? node.label),
                sep: true,
              },
              {
                label: t("action.refresh"),
                icon: <RefreshCw size={15} />,
                onClick: () => {
                  setMenu(null);
                  void s.refreshNode(node.key, { deep: true });
                },
              },
              {
                label: t("action.edit"),
                icon: <SquarePen size={15} />,
                onClick: () => {
                  s.openDialog(cfg);
                  setMenu(null);
                },
              },
              {
                label: t("action.delete"),
                icon: <Trash2 size={15} />,
                danger: true,
                onClick: () => void removeConnection(node.connId, cfg?.name ?? node.label),
              },
            ]
          : [
              {
                label: t("action.connect"),
                icon: <Plug size={15} />,
                onClick: () => {
                  s.connect(node.connId).catch(() => {});
                  setMenu(null);
                },
              },
              {
                label: t("action.edit"),
                icon: <SquarePen size={15} />,
                onClick: () => {
                  s.openDialog(cfg);
                  setMenu(null);
                },
              },
              {
                label: t("action.delete"),
                icon: <Trash2 size={15} />,
                danger: true,
                onClick: () => void removeConnection(node.connId, cfg?.name ?? node.label),
              },
            ];
      case "database":
      case "schema":
        return [
          {
            label: t("action.openBrowser"),
            icon: <TableProperties size={15} />,
            onClick: () => {
              void s.openDatabaseTab(node);
              setMenu(null);
            },
          },
          { label: t("action.newQuery"), icon: <SquareTerminal size={15} />, onClick: () => newQuery() },
          ...(node.database
            ? [
                {
                  label: "导入 CSV / Excel…",
                  icon: <Upload size={15} />,
                  onClick: () => {
                    setMenu(null);
                    setImportTarget({ connId: node.connId, database: node.database!, schema: node.schema });
                  },
                },
              ]
            : []),
          {
            label: t("action.refresh"),
            icon: <RefreshCw size={15} />,
            onClick: () => {
              s.refreshNode(node.key);
              setMenu(null);
            },
          },
          hideItem,
          ...(canDropDatabase ? [deleteItem] : []),
        ];
      case "folder":
        return [
          ...(node.database && node.folderType === "tables"
            ? [
                {
                  label: "导入 CSV / Excel…",
                  icon: <Upload size={15} />,
                  onClick: () => {
                    setMenu(null);
                    setImportTarget({ connId: node.connId, database: node.database!, schema: node.schema });
                  },
                },
              ]
            : []),
          {
            label: t("action.refresh"),
            icon: <RefreshCw size={15} />,
            onClick: () => {
              s.refreshNode(node.key);
              setMenu(null);
            },
          },
        ];
      case "table":
      case "view":
        return [
          {
            label: "新鲜度与指标",
            icon: <Radar size={15} />,
            onClick: () => {
              openEntity360({
                connId: node.connId,
                connName: cfg?.name,
                database: node.database,
                schema: node.schema,
                table: node.table ?? node.label,
                objectKind: node.kind === "view" ? "view" : "table",
              });
              setMenu(null);
            },
          },
          {
            label: t("action.openDetails"),
            icon: <TableProperties size={15} />,
            onClick: () => {
              s.openTableInspector(node);
              setMenu(null);
            },
          },
          {
            label: t("action.openData"),
            icon: <TableProperties size={15} />,
            onClick: () => {
              void s.openTableTab(node);
              setMenu(null);
            },
          },
          { label: t("action.newQuery"), icon: <SquareTerminal size={15} />, onClick: () => newQuery() },
          ...(node.kind === "table" && node.database
            ? [
                {
                  label: "导入数据 (CSV / Excel)…",
                  icon: <Upload size={15} />,
                  onClick: () => {
                    setMenu(null);
                    setImportTarget({
                      connId: node.connId,
                      database: node.database!,
                      schema: node.schema,
                      initialTable: node.table ?? node.label,
                    });
                  },
                },
              ]
            : []),
          {
            sep: true,
            label: "问 AI",
            icon: <Sparkles size={15} />,
            onClick: () => {
              const name = node.table ?? node.label;
              useAi.getState().seedAsk(
                `解释一下 ${name} 这张表:大致用途、关键字段的含义,并给出一个示例的只读查询。`,
              );
              setMenu(null);
            },
          },
          {
            label: t("action.copyName"),
            icon: <Copy size={15} />,
            onClick: () => copy(node.table ?? node.label),
          },
          hideItem,
          deleteItem,
        ];
      case "procedure":
      case "function":
        return [
          { label: "打开执行面板", icon: <Code2 size={15} />, onClick: () => s.openRoutineTab(node) },
          { label: t("action.copyName"), icon: <Copy size={15} />, onClick: () => copy(node.label) },
          ...(canDropRoutine ? [deleteItem] : []),
        ];
      case "column":
        return [
          { label: t("action.copyName"), icon: <Copy size={15} />, onClick: () => copy(node.label) },
        ];
    }
  };

  const SECTIONS: { key: Section; label: string; icon: React.ReactNode; badge?: number }[] = [
    { key: "conn", label: t("sidebar.tabConnections"), icon: <DbIcon size={13} />, badge: connections.length || undefined },
    { key: "editor", label: t("sidebar.tabEditors"), icon: <Code2 size={13} />, badge: tabCount || undefined },
    { key: "files", label: t("sidebar.tabFiles"), icon: <Files size={13} />, badge: savedQueries.length || undefined },
  ];

  return (
    <aside className="sidebar" style={{ width: "100%", height: "100%" }}>
      <div className="side-tabs">
        {SECTIONS.map((s) => (
          <button
            key={s.key}
            className={`side-tab ${section === s.key ? "on" : ""}`}
            onClick={() => changeSection(s.key)}
            title={s.badge ? `${s.label} · ${s.badge}` : s.label}
            aria-label={s.badge ? `${s.label} · ${s.badge}` : s.label}
            aria-pressed={section === s.key}
          >
            {s.icon}
            <span className="st-label">{s.label}</span>
            {s.badge ? <span className="st-badge">{s.badge}</span> : null}
          </button>
        ))}
      </div>

      <div className="sidebar-head">
        <span className="title">
          {section === "conn" ? t("sidebar.connections") : section === "editor" ? t("sidebar.openEditors") : t("sidebar.tabFiles")}
        </span>
        {section === "conn" && (
          <button
            className="icon-btn"
            title={t("sidebar.refreshObjects")}
            aria-label={t("sidebar.refreshObjects")}
            disabled={!hasConnections || refreshing}
            onClick={async () => {
              const state = useApp.getState();
              const connectedRoots = state.rootKeys.filter(key => {
                const node = state.nodes[key];
                return node && state.meta[node.connId];
              });
              setRefreshing(true);
              try {
                await Promise.all(connectedRoots.map(key => state.refreshNode(key, { silent: true, deep: true })));
              } finally {
                setRefreshing(false);
              }
            }}
          >
            <RefreshCw size={15} className={refreshing ? "spin" : undefined} />
          </button>
        )}
        {section === "conn" && hiddenCount > 0 && (
          <button
            className={`icon-btn ${showHidden ? "on" : ""}`}
            title={showHidden ? "隐藏已隐藏项" : `显示 ${hiddenCount} 个已隐藏项`}
            onClick={() => useApp.getState().toggleShowHidden()}
          >
            {showHidden ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
        )}
        {section === "conn" && (
          <button className="icon-btn" title={t("toolbar.newConnection")} onClick={() => useApp.getState().openDialog()}>
            <Plus size={17} />
          </button>
        )}
        {section === "editor" && tabCount > 0 && (
          <button
            className="icon-btn"
            title="关闭全部编辑器"
            onClick={() => useApp.getState().tabs.forEach((tb) => useApp.getState().closeTab(tb.id))}
          >
            <X size={16} />
          </button>
        )}
      </div>

      <SidebarBody viewport={body} positions={scrollPositions} section={section}
        showTree={section === "conn" && connections.length > 0} onContext={openContext}>
        {section === "conn" && connections.length === 0 && (
          <div className="sidebar-empty">
            <DbIcon size={30} style={{ color: "var(--text-3)" }} />
            <h4>{t("sidebar.noConnections")}</h4>
            <p>{t("sidebar.emptyHelp")}</p>
            <button className="btn primary" onClick={() => useApp.getState().openDialog()}>
              <Plus size={15} /> {t("toolbar.newConnection")}
            </button>
            <div style={{ height: 10 }} />
            <button className="btn" onClick={() => useApp.getState().createDemo()}>
              <Sparkles size={15} /> {t("sidebar.tryDemo")}
            </button>
          </div>
        )}
        {section === "editor" && <EditorList />}
        {section === "files" && <FilesPanel onOpenHistory={() => setHistoryOpen(true)} />}
      </SidebarBody>

      {confirmDialog}
      {deleteNode && <DeleteObjectDialog key={deleteNode.key} node={deleteNode} onClose={() => setDeleteNode(null)}/>}
      {importTarget && (
        <Suspense fallback={null}>
          <DataImportDialog
            connId={importTarget.connId}
            database={importTarget.database}
            schema={importTarget.schema}
            initialTable={importTarget.initialTable}
            onClose={() => setImportTarget(null)}
          />
        </Suspense>
      )}
      {historyOpen && (
        <Suspense fallback={null}>
          <QueryHistoryDialog onClose={() => setHistoryOpen(false)} />
        </Suspense>
      )}
      {menu && (
        <>
          <div className="ctx-backdrop" onMouseDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div className="ctx-menu" ref={menuFit.ref} style={menuFit.style}>
            {buildItems(menu.node).map((it, i) => (
              <div key={i}>
                {it.sep && <div className="ctx-sep" />}
                <div className={`ctx-item ${it.danger ? "danger" : ""}`} onClick={it.onClick}>
                  {it.icon}
                  {it.label}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
