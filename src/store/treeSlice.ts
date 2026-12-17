import { reconcileTableTabs } from "./tableMetadata";
import { api } from "../lib/api";
import { translate } from "../i18n";
import type { AppSlice, AppState, TreeNode } from "./appTypes";
import { connKey, dbKey, schemaKey } from "./stateKeys";
import { buildNamespaceChildren, columnNodes, folderLabel } from "./treeModel";
import { loadHidden, loadNodeOrder, orderChildKeys, persistConnOrder, persistHidden, persistNodeOrder } from "./treePreferences";
type TreeSlice = AppSlice<
  | "nodes"
  | "rootKeys"
  | "hiddenKeys"
  | "showHidden"
  | "nodeOrder"
  | "selectedKey"
  | "toggleNode"
  | "selectNode"
  | "setNodeHidden"
  | "toggleShowHidden"
  | "reorderConnections"
  | "reorderChild"
  | "loadChildren"
  | "afterObjectDrop"
  | "refreshNode"
>;

interface Children {
    nodes: Record<string, TreeNode>;
    childKeys: string[];
    warning?: string;
}

// Tables/views and procedures/functions can have different access rights.
// An unavailable group has no count. An empty successful group has a count of zero.
async function fetchNamespace(node: TreeNode, schema: string, getState: () => AppState): Promise<Children> {
    const { key, connId } = node;
    const db = node.database!;
    const [tables, routines] = await Promise.allSettled([
        api.listTables(connId, db, schema),
        api.listRoutines(connId, db, schema),
    ]);
    const { language, nodeOrder } = getState();
    const warnings: string[] = [];
    if (tables.status === "rejected")
        warnings.push([translate(language, "folder.tables"), translate(language, "folder.views"), String(tables.reason)].join(" · "));
    if (routines.status === "rejected")
        warnings.push([translate(language, "folder.procedures"), translate(language, "folder.functions"), String(routines.reason)].join(" · "));
    if (warnings.length === 2) throw new Error(warnings.join("\n"));
    const built = buildNamespaceChildren(key, connId, db, schema,
        tables.status === "fulfilled" ? tables.value : undefined,
        routines.status === "fulfilled" ? routines.value : undefined,
        language, nodeOrder);
    return { ...built, warning: warnings[0] };
}

async function fetchNodeChildren(node: TreeNode, getState: () => AppState): Promise<Children> {
    const { key, connId } = node;
    const state = getState();
    const meta = state.meta[connId];
    let newNodes: Record<string, TreeNode> = {};
    let childKeys: string[] = [];
    if (node.kind === "connection") {
        if (meta?.kind === "sqlite") {
            const k = dbKey(connId, "main");
            newNodes[k] = {
                key: k,
                kind: "database",
                label: "main",
                connId,
                database: "main",
                schema: "main",
                childKeys: [],
                hasChildren: true,
                loaded: false,
                loading: false,
                expanded: true,
            };
            childKeys = [k];
        }
        else if (meta?.hasMultipleDatabases) {
            const dbs = await api.listDatabases(connId);
            for (const db of dbs) {
                const k = dbKey(connId, db);
                newNodes[k] = {
                    key: k,
                    kind: "database",
                    label: db,
                    connId,
                    database: db,
                    childKeys: [],
                    hasChildren: true,
                    loaded: false,
                    loading: false,
                    expanded: false,
                };
                childKeys.push(k);
            }
        }
        else {
            // Postgres: browse the connected database.
            const db = meta?.currentDatabase || "";
            const k = dbKey(connId, db);
            newNodes[k] = {
                key: k,
                kind: "database",
                label: db,
                connId,
                database: db,
                childKeys: [],
                hasChildren: true,
                loaded: false,
                loading: false,
                expanded: true,
            };
            childKeys.push(k);
        }
    }
    else if (node.kind === "database") {
        const db = node.database!;
        if (meta?.hasSchemas) {
            const schemas = await api.listSchemas(connId, db);
            for (const s of schemas) {
                const k = schemaKey(connId, db, s);
                newNodes[k] = {
                    key: k,
                    kind: "schema",
                    label: s,
                    connId,
                    database: db,
                    schema: s,
                    childKeys: [],
                    hasChildren: true,
                    loaded: false,
                    loading: false,
                    expanded: s === "public",
                };
                childKeys.push(k);
            }
        }
        else {
            return fetchNamespace(node, meta?.kind === "sqlite" ? "main" : "", getState);
        }
    }
    else if (node.kind === "schema") {
        return fetchNamespace(node, node.schema!, getState);
    }
    else if (node.kind === "table" || node.kind === "view") {
        const cols = await api.listColumns(connId, node.database ?? "", node.schema ?? "", node.table!);
        const built = columnNodes(key, connId, node.database ?? "", node.schema ?? "", node.table!, cols, getState().language);
        newNodes = built.nodes;
        childKeys = built.childKeys;
    }
    return { nodes: newNodes, childKeys };
}

function retainSubtreeKeys(rootKey: string, nodes: Record<string, TreeNode>, keep: Set<string>): void {
    if (keep.has(rootKey))
        return;
    keep.add(rootKey);
    const cur = nodes[rootKey];
    if (!cur)
        return;
    for (const childKey of cur.childKeys) {
        retainSubtreeKeys(childKey, nodes, keep);
    }
}

export const createTreeSlice: TreeSlice = (set, get) => {
  const requests = new Map<string, object>();
  return {
    nodes: {},
    rootKeys: [],
    hiddenKeys: loadHidden(),
    showHidden: false,
    nodeOrder: loadNodeOrder(),
    selectedKey: undefined,
    async toggleNode(key) {
        const node = get().nodes[key];
        if (!node || !node.hasChildren)
            return;
        const expanded = !node.expanded;
        set((s) => ({ nodes: { ...s.nodes, [key]: { ...node, expanded } } }));
        if (expanded && !node.loaded) {
            await get().loadChildren(key);
        }
    },
    selectNode(key) {
        set({ selectedKey: key });
    },
    setNodeHidden(key, hidden) {
        const current = new Set(get().hiddenKeys);
        if (hidden)
            current.add(key);
        else
            current.delete(key);
        const arr = [...current];
        try {
            persistHidden(arr);
        } catch (error) {
            get().showToast({ kind: "error", text: String(error) });
            return;
        }
        set({ hiddenKeys: arr });
    },
    toggleShowHidden() {
        set((s) => ({ showHidden: !s.showHidden }));
    },
    reorderConnections(fromId, toId) {
        if (fromId === toId)
            return;
        const conns = [...get().connections];
        const from = conns.findIndex((c) => c.id === fromId);
        const to = conns.findIndex((c) => c.id === toId);
        if (from < 0 || to < 0)
            return;
        const [moved] = conns.splice(from, 1);
        conns.splice(to, 0, moved);
        try {
            persistConnOrder(conns.map((c) => c.id));
        } catch (error) {
            get().showToast({ kind: "error", text: String(error) });
            return;
        }
        set({ connections: conns, rootKeys: conns.map((c) => connKey(c.id)) });
    },
    reorderChild(parentKey, fromKey, toKey) {
        if (fromKey === toKey)
            return;
        const parent = get().nodes[parentKey];
        if (!parent)
            return;
        const keys = [...parent.childKeys];
        const from = keys.indexOf(fromKey);
        const to = keys.indexOf(toKey);
        if (from < 0 || to < 0)
            return;
        const [moved] = keys.splice(from, 1);
        keys.splice(to, 0, moved);
        const nextOrder = { ...get().nodeOrder, [parentKey]: keys };
        try {
            persistNodeOrder(nextOrder);
        } catch (error) {
            get().showToast({ kind: "error", text: String(error) });
            return;
        }
        set((s) => ({
            nodeOrder: nextOrder,
            nodes: { ...s.nodes, [parentKey]: { ...s.nodes[parentKey], childKeys: keys } },
        }));
    },
    async loadChildren(key) {
        const node = get().nodes[key];
        if (!node || node.loaded || node.loading)
            return;
        const owner = {};
        const meta = get().meta[node.connId];
        requests.set(key, owner);
        const isCurrent = () => requests.get(key) === owner && get().meta[node.connId] === meta;
        set((s) => ({ nodes: { ...s.nodes, [key]: { ...node, loading: true } } }));
        try {
            const { nodes: newNodes, childKeys, warning } = await fetchNodeChildren(node, get);
            if (!isCurrent()) return;
            if (warning) get().showToast({ kind: "error", text: warning });
            set((s) => {
                if (!s.nodes[key])
                    return {};
                const nodes = { ...s.nodes, ...newNodes };
                const orderedKeys = orderChildKeys(key, childKeys, s.nodeOrder);
                nodes[key] = { ...nodes[key], childKeys: orderedKeys, loaded: true, loading: false };
                return { nodes };
            });
            // Kick off loads for children that were created pre-expanded (schemas/dbs).
            for (const [k, n] of Object.entries(newNodes)) {
                if (n.expanded && !n.loaded) {
                    void get().loadChildren(k);
                }
            }
        }
        catch (e) {
            if (!isCurrent()) return;
            get().showToast({ kind: "error", text: String(e) });
            set((s) => (s.nodes[key] ? { nodes: { ...s.nodes, [key]: { ...s.nodes[key], loading: false } } } : {}));
        }
        finally {
            if (requests.get(key) === owner) requests.delete(key);
        }
    },
    async afterObjectDrop(node) {
        const droppedDatabase = node.kind === "database";
        const state = get();
        // Preserve query drafts; only object browsers for the deleted target are closed.
        for (const tab of state.tabs) {
            if (tab.connId !== node.connId || tab.database !== node.database) continue;
            const sameObject = droppedDatabase
                || tab.kind === "table" && tab.schema === (node.schema ?? "") && tab.table === (node.table ?? node.label)
                || tab.kind === "routine" && tab.schema === (node.schema ?? "") && tab.routineName === node.label && tab.routineKind === node.kind;
            if ((tab.kind === "table" || tab.kind === "database" || tab.kind === "routine") && sameObject)
                get().closeTab(tab.id, true);
        }
        let parentKey: string | undefined;
        set((s) => {
            const catalogs = { ...s.catalogs };
            for (const key of Object.keys(catalogs))
                if (key.startsWith(`${node.connId}\u0000`))
                    delete catalogs[key];
            const meta = { ...s.meta };
            if (droppedDatabase && meta[node.connId]?.currentDatabase === node.database && ["mysql", "mariadb", "clickhouse"].includes(meta[node.connId].kind))
                meta[node.connId] = { ...meta[node.connId], currentDatabase: meta[node.connId].kind === "clickhouse" ? "system" : "" };

            // Remove the dropped node in-place immediately so open sibling folders stay pinned
            // without flashing to an empty loading state or resetting expansion defaults.
            const parent = Object.values(s.nodes).find((n) => n.childKeys.includes(node.key));
            parentKey = parent?.key;
            const nodes: Record<string, TreeNode> = {};
            const droppedPrefix = `${node.key}/`;
            for (const [k, existing] of Object.entries(s.nodes)) {
                if (k === node.key || k.startsWith(droppedPrefix))
                    continue;
                nodes[k] = existing;
            }
            let selectedKey = s.selectedKey;
            if (parent && nodes[parent.key]) {
                const removedIdx = parent.childKeys.indexOf(node.key);
                const nextChildKeys = parent.childKeys.filter((k) => k !== node.key);
                if (selectedKey === node.key || selectedKey?.startsWith(droppedPrefix)) {
                    selectedKey = nextChildKeys[Math.min(Math.max(0, removedIdx), nextChildKeys.length - 1)] ?? parent.key;
                }
                if (parent.kind === "folder" && parent.folderType) {
                    const hasChildren = nextChildKeys.length > 0;
                    nodes[parent.key] = {
                        ...parent,
                        label: folderLabel(s.language, parent.folderType, nextChildKeys.length),
                        childKeys: nextChildKeys,
                        hasChildren,
                        expanded: hasChildren ? parent.expanded : false,
                    };
                }
                else {
                    nodes[parent.key] = { ...parent, childKeys: nextChildKeys };
                }
            }
            else if (selectedKey === node.key || selectedKey?.startsWith(droppedPrefix)) {
                selectedKey = undefined;
            }
            return { catalogs, meta, nodes, selectedKey };
        });
        const refreshKey = droppedDatabase ? connKey(node.connId) : parentKey;
        if (refreshKey)
            await get().refreshNode(refreshKey, { silent: true });
    },
    async refreshNode(key, options) {
        const node = get().nodes[key];
        if (!node)
            return;
        if (node.kind === "folder") {
            const parentKey = key.slice(0, key.lastIndexOf("/f:"));
            await get().refreshNode(parentKey, options);
            return;
        }
        const meta = get().meta[node.connId];
        if (!meta) return;
        const owner = {};
        requests.set(key, owner);
        const isCurrent = () => requests.get(key) === owner && get().meta[node.connId] === meta;
        const silent = !!options?.silent;
        if (!silent) {
            set((s) => (s.nodes[key]
                ? { nodes: { ...s.nodes, [key]: { ...s.nodes[key], loading: true, expanded: true } } }
                : {}));
        }
        try {
            const currentTarget = get().nodes[key] ?? node;
            const { nodes: fetchedNodes, childKeys, warning } = await fetchNodeChildren(currentTarget, get);
            if (!isCurrent()) return;
            if (warning && !silent) get().showToast({ kind: "error", text: warning });
            const freshAutoLoadKeys: string[] = [];
            const expandedReloadKeys: string[] = [];
            set((s) => {
                const prevTarget = s.nodes[key];
                if (!prevTarget)
                    return {};
                const reconciled: Record<string, TreeNode> = {};
                const keepKeys = new Set<string>([key]);
                for (const [k, fresh] of Object.entries(fetchedNodes)) {
                    const prev = s.nodes[k];
                    if (prev) {
                        // A failed group must not clear the folder, selection or expanded columns.
                        if (fresh.kind === "folder" && !fresh.loaded && prev.loaded) {
                            retainSubtreeKeys(k, s.nodes, keepKeys);
                            continue;
                        }
                        const expanded = fresh.hasChildren ? prev.expanded : false;
                        if (!fresh.loaded && prev.loaded) {
                            reconciled[k] = {
                                ...fresh,
                                childKeys: prev.childKeys,
                                loaded: true,
                                expanded,
                            };
                            retainSubtreeKeys(k, s.nodes, keepKeys);
                            if ((expanded && !silent) || options?.deep)
                                expandedReloadKeys.push(k);
                        }
                        else {
                            reconciled[k] = { ...fresh, expanded };
                            keepKeys.add(k);
                        }
                    }
                    else {
                        reconciled[k] = fresh;
                        keepKeys.add(k);
                        if (fresh.expanded && !fresh.loaded)
                            freshAutoLoadKeys.push(k);
                    }
                }
                const subtreePrefix = `${key}/`;
                const nextNodes: Record<string, TreeNode> = {};
                for (const [k, existing] of Object.entries(s.nodes)) {
                    if (k.startsWith(subtreePrefix) && !keepKeys.has(k))
                        continue;
                    nextNodes[k] = existing;
                }
                for (const [k, merged] of Object.entries(reconciled)) {
                    nextNodes[k] = merged;
                }
                const orderedKeys = orderChildKeys(key, childKeys, s.nodeOrder);
                nextNodes[key] = {
                    ...prevTarget,
                    childKeys: orderedKeys,
                    loaded: true,
                    loading: false,
                    expanded: silent ? prevTarget.expanded : true,
                };
                const selectedKey = s.selectedKey && s.selectedKey.startsWith(subtreePrefix) && !nextNodes[s.selectedKey]
                    ? undefined
                    : s.selectedKey;
                return { nodes: nextNodes, selectedKey, tabs: reconcileTableTabs(s.tabs, reconciled) };
            });
            for (const k of freshAutoLoadKeys) {
                void get().loadChildren(k);
            }
            if (node.kind === "database" || node.kind === "schema") {
                void get().loadCatalog(node.connId, node.database, true);
            }
            await Promise.all(expandedReloadKeys.map(k =>
                get().refreshNode(k, { silent: true, deep: options?.deep })
            ));
        }
        catch (e) {
            if (!isCurrent()) return;
            get().showToast({ kind: "error", text: String(e) });
            set((s) => (s.nodes[key] ? { nodes: { ...s.nodes, [key]: { ...s.nodes[key], loading: false } } } : {}));
        }
        finally {
            if (requests.get(key) === owner) requests.delete(key);
        }
    }
  };
};
