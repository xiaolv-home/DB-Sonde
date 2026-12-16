import { memo } from "react";
import {
  Database,
  Layers,
  Folder,
  FolderOpen,
  Table2,
  Eye,
  KeyRound,
  ChevronRight,
  Loader2,
  SquareTerminal,
  Circle,
  Braces,
  Workflow,
} from "lucide-react";
import { useApp, type TreeNode } from "../store/appStore";
import DatabaseLogo from "./DatabaseLogo";
import { connectionAccent, databaseBrand, type DatabaseBrand } from "../lib/databaseIdentity";
import { useI18n } from "../hooks/useI18n";

function NodeIcon({ node, engine }: { node: TreeNode; engine?: DatabaseBrand }) {
  switch (node.kind) {
    case "connection":
      return engine ? <DatabaseLogo engine={engine} /> : null;
    case "database":
      return <Database size={15} />;
    case "schema":
      return <Layers size={15} />;
    case "folder":
      return node.expanded ? <FolderOpen size={15} /> : <Folder size={15} />;
    case "table":
      return <Table2 size={15} />;
    case "view":
      return <Eye size={15} />;
    case "procedure":
      return <Workflow size={15} />;
    case "function":
      return <Braces size={15} />;
    case "column":
      return node.isPk ? (
        <KeyRound size={13} style={{ color: "var(--amber)" }} />
      ) : (
        <Circle size={7} style={{ color: "var(--text-3)" }} />
      );
  }
}

interface Props {
  node: TreeNode;
  hidden: boolean;
  depth: number;
  parentKey?: string;
  onContext: (node: TreeNode, e: React.MouseEvent) => void;
}

const TreeRow = memo(function TreeNodeRow({ node, hidden, depth, parentKey, onContext }: Props) {
  const { t } = useI18n();
  const selected = useApp((s) => s.selectedKey === node.key);
  const { connId } = node;
  const meta = useApp(s => node.kind === "connection" ? s.meta[connId] : undefined);
  const connected = !!meta;
  const connecting = useApp((s) => node.kind === "connection" && !!s.connecting[node.connId]);
  const config = useApp(s => node.kind === "connection" ? s.connections.find(c => c.id === connId) : undefined);
  const connColor = config && connectionAccent(config);
  const engine = config && databaseBrand(config, meta?.serverVersion);

  const isConn = node.kind === "connection";
  const isTableish = node.kind === "table" || node.kind === "view";

  // Double-click = "open" (never expand): connect / open browser / open table.
  // Expanding is only done via the twisty arrow.
  const open = () => {
    const s = useApp.getState();
    if (isConn) {
      if (!connected) s.connect(node.connId).catch(() => {});
      else s.openQueryTab({ connId: node.connId, title: t("query.title") });
      return;
    }
    if (node.kind === "database" || node.kind === "schema") void s.openDatabaseTab(node);
    else if (node.kind === "procedure" || node.kind === "function") s.openRoutineTab(node);
    else if (isTableish) s.openTableInspector(node);
    else if (node.hasChildren) void s.toggleNode(node.key); // folders have nothing to open
  };

  // Single-click only selects the row — it must not expand it.
  const onClick = () => useApp.getState().selectNode(node.key);

  const busy = isConn ? connecting : node.loading;
  const showTwisty = node.hasChildren && (!isConn || connected);

  return (
    <div
      className={`node ${node.kind}${isConn && connColor ? " tinted" : ""}${selected ? " selected" : ""}${hidden ? " hidden-node" : ""}`}
      style={{
        paddingLeft: 6 + depth * 14,
        ...(isConn && connColor ? ({ ["--conn-tint"]: connColor } as React.CSSProperties) : {}),
      }}
      aria-busy={busy}
      draggable={isConn || !!parentKey}
      onDragStart={(e) => {
        if (isConn) e.dataTransfer.setData("text/conn", node.connId);
        else if (parentKey) e.dataTransfer.setData("text/node", node.key);
        else return;
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        const types = e.dataTransfer.types;
        if (isConn && types.includes("text/conn")) e.preventDefault();
        else if (parentKey && types.includes("text/node")) e.preventDefault();
      }}
      onDrop={(e) => {
        const types = e.dataTransfer.types;
        if (isConn && types.includes("text/conn")) {
          e.preventDefault();
          const from = e.dataTransfer.getData("text/conn");
          if (from) useApp.getState().reorderConnections(from, node.connId);
        } else if (parentKey && types.includes("text/node")) {
          e.preventDefault();
          const from = e.dataTransfer.getData("text/node");
          if (from && from !== node.key) useApp.getState().reorderChild(parentKey, from, node.key);
        }
      }}
      onClick={onClick}
      onDoubleClick={open}
      onContextMenu={(e) => onContext(node, e)}
      title={node.detail ? `${node.label} · ${node.detail}` : node.label}
    >
      <span
        className={`twisty ${node.expanded ? "open" : ""} ${showTwisty ? "" : "leaf"}`}
        onClick={(e) => {
          if (showTwisty) {
            e.stopPropagation();
            useApp.getState().toggleNode(node.key);
          }
        }}
      >
        <ChevronRight size={13} />
      </span>

      {isConn ? (
        <span className={`dot ${connected ? "on" : ""} ${connecting ? "connecting" : ""}`} />
      ) : null}

      <span className="nicon">
        <NodeIcon node={node} engine={engine} />
        {busy && <span className="node-busy" role="status" aria-label={t("tree.loading")}>
          <Loader2 size={13} className="spin" />
        </span>}
      </span>

      <span className="label">{node.label}</span>
      {node.detail ? <span className="detail">{node.detail}</span> : null}

      {isConn && connected ? (
        <span
          className="row-action"
          style={{ marginLeft: "auto" }}
          onClick={(e) => {
            e.stopPropagation();
            useApp.getState().openQueryTab({ connId: node.connId, title: t("query.title") });
          }}
          title={t("action.newQuery")}
        >
          <SquareTerminal size={14} />
        </span>
      ) : null}
    </div>
  );
});

export default TreeRow;
