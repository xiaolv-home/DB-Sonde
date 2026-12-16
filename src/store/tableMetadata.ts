import type { TableInfo } from "../types";
import type { TableTab, TreeNode, WorkspaceTab } from "./appTypes";
import { dbKey, schemaKey } from "./stateKeys";

function keyFor(tab: TableTab, nodes: Record<string, TreeNode>) {
  const { connId, database, schema, table } = tab;
  const direct = dbKey(connId, database) + "/t:" + table;
  const nested = schemaKey(connId, database, schema) + "/t:" + table;
  const key = nodes[nested] ? nested : direct;
  const node = nodes[key];
  return node && node.connId === connId && node.database === database && node.schema === schema
    && node.table === table && node.kind === tab.objectKind ? key : undefined;
}

// An omitted field means unknown. An explicit null clears an old comment or statistic.
function merge(previous: TableInfo | undefined, fresh: TableInfo) {
  const info = { ...previous, ...fresh };
  if (fresh.comment === undefined && previous) info.comment = previous.comment;
  return info;
}

export function reconcileTableTabs(tabs: WorkspaceTab[], refreshed: Record<string, TreeNode>) {
  let changed = false;
  const next = tabs.map(tab => {
    if (tab.kind !== "table") return tab;
    const key = keyFor(tab, refreshed);
    const info = key && refreshed[key].objectInfo;
    if (!info || info === tab.objectInfo) return tab;
    changed = true;
    return { ...tab, objectInfo: merge(tab.objectInfo, info) };
  });
  return changed ? next : tabs;
}

export function publishTableDetails(tabs: WorkspaceTab[], nodes: Record<string, TreeNode>,
  id: string, expected: TableInfo | undefined, fresh: TableInfo) {
  const tab = tabs.find(item => item.id === id);
  if (tab?.kind !== "table" || tab.objectInfo !== expected || tab.table !== fresh.name
      || tab.objectKind !== fresh.kind) return {};
  const key = keyFor(tab, nodes);
  const objectInfo = merge(tab.objectInfo, fresh);
  return {
    tabs: tabs.map(item => item === tab ? { ...tab, objectInfo } : item),
    nodes: key ? { ...nodes, [key]: { ...nodes[key], objectInfo } } : nodes,
  };
}
