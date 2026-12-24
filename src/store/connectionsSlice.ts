import { translate } from "../i18n";
import { api } from "../lib/api";
import type { ConnectionConfig } from "../types";
import type { AppSlice } from "./appTypes";
import { assertConnectionIdle } from "./connectionActivity";
import { connKey } from "./stateKeys";
import { connectionNode } from "./treeModel";
import { applyConnOrder, loadConnOrder } from "./treePreferences";
export function connectionEndpointChanged(previous: ConnectionConfig, next: ConnectionConfig) {
    const keys = ["kind", "host", "port", "username", "database", "sslMode", "oracleThick"] as const;
    return keys.some(key => previous[key] !== next[key]);
}
const sessionPasswords = new Map<string, string>();
type ConnectionsSlice = AppSlice<
  | "connections"
  | "connectionsReady"
  | "connectionsError"
  | "restoreNotice"
  | "meta"
  | "autocommit"
  | "connecting"
  | "dialogOpen"
  | "openDialog"
  | "closeDialog"
  | "refreshConnections"
  | "deleteConnection"
  | "connect"
  | "rememberSessionPassword"
  | "closePasswordPrompt"
  | "disconnect"
  | "setAutocommit"
  | "commitSession"
  | "rollbackSession"
>;

export const createConnectionsSlice: ConnectionsSlice = (set, get) => {
  let listVersion = 0;
  return {
    connections: [],
    connectionsReady: false,
    restoreNotice: {},
    meta: {},
    autocommit: {},
    connecting: {},
    dialogOpen: false,
    openDialog(editing) {
        set({ dialogOpen: true, dialogEditing: editing });
    },
    closeDialog() {
        set({ dialogOpen: false, dialogEditing: undefined });
    },
    async refreshConnections() {
        const version = ++listVersion;
        const profiles = await api.listConnections().catch(error => {
            if (version === listVersion) throw error;
            return null;
        });
        if (!profiles || version !== listVersion) return;
        const connections = applyConnOrder(profiles, loadConnOrder());
        const live = new Map(connections.map(connection => [connection.id, connection]));
        const invalidated = new Set(get().connections.flatMap(previous => {
            const next = live.get(previous.id);
            return !next || connectionEndpointChanged(previous, next) ? [previous.id] : [];
        }));
        for (const id of invalidated) sessionPasswords.delete(id);
        const keep = (id: string) => live.has(id) && !invalidated.has(id);
        const state = get();
        const nodes = Object.fromEntries(Object.entries(state.nodes).filter(([, node]) => keep(node.connId)));
        const meta = Object.fromEntries(Object.entries(state.meta).filter(([id]) => keep(id)));
        const catalogs = Object.fromEntries(Object.entries(state.catalogs).filter(([key]) => keep(key.split("\u0000")[0])));
        const autocommit = Object.fromEntries(Object.entries(state.autocommit).filter(([id]) => keep(id)));
        const rootKeys: string[] = [];
        for (const c of connections) {
            const key = connKey(c.id);
            rootKeys.push(key);
            if (!nodes[key])
                nodes[key] = connectionNode(c);
            else
                nodes[key] = { ...nodes[key], label: c.name };
        }
        const restoreNotice = Object.fromEntries(Object.entries(state.restoreNotice).filter(([id]) => keep(id)));
        const passwordPromptId = state.passwordPromptId && keep(state.passwordPromptId) ? state.passwordPromptId : undefined;
        set({ connections, nodes, rootKeys, meta, catalogs, autocommit, restoreNotice, passwordPromptId,
            connectionsReady: true, connectionsError: undefined });
        // A tab that outlives its connection is stranded: it cannot connect and it
        // cannot close itself, so it sits on "connect and open" forever — and since
        // the workspace is persisted, restarting brings it right back. Clean up here
        // rather than in deleteConnection so a connection removed any other way is
        // covered too. Same rule treeSlice uses when a database or table is dropped:
        // close the object browsers, keep the SQL the user wrote in query tabs.
        for (const tab of get().tabs)
            if ((tab.kind === "table" || tab.kind === "database" || tab.kind === "routine") &&
                tab.connId && !live.has(tab.connId))
                get().closeTab(tab.id, true);
    },
    async deleteConnection(id) {
        assertConnectionIdle(get(), id);
        if (get().autocommit[id] === false) throw new Error(translate(get().language, "connection.manualDelete"));
        await api.deleteConnection(id);
        sessionPasswords.delete(id);
        await get().refreshConnections();
        get().showToast({ kind: "info", text: translate(get().language, "connection.removed") });
    },
    async connect(id, password, source = "manual") {
        const config = get().connections.find((item) => item.id === id);
        if (!config) {
            // The connection was deleted. Returning silently makes the button in the
            // stranded-tab placeholder look dead — nothing happens, no explanation.
            get().showToast({ kind: "error", text: translate(get().language, "connection.missing") });
            return;
        }
        const stillCurrent = () => {
            const current = get().connections.find(c => c.id === id);
            return current && !connectionEndpointChanged(config, current);
        };
        const needsPassword = config.kind !== "sqlite";
        if (get().connecting[id] || get().meta[id])
            return;
        if (password != null)
            sessionPasswords.set(id, password);
        const sessionPassword = needsPassword ? (sessionPasswords.get(id) ?? null) : null;
        set((s) => {
            const restoreNotice = { ...s.restoreNotice };
            delete restoreNotice[id];
            return { connecting: { ...s.connecting, [id]: true }, restoreNotice };
        });
        try {
            const meta = await api.connect(id, sessionPassword);
            if (!stillCurrent()) return;
            set((s) => ({
                meta: { ...s.meta, [id]: meta },
                autocommit: { ...s.autocommit, [id]: true },
            }));
            if (get().passwordPromptId === id) set({ passwordPromptId: undefined });
            // Auto-expand the connection root.
            const key = connKey(id);
            const node = get().nodes[key];
            if (node) {
                set((s) => ({
                    nodes: { ...s.nodes, [key]: { ...node, expanded: true } },
                }));
                await get().loadChildren(key);
            }
            if (get().meta[id] !== meta) return;
            void get().loadCatalog(id, meta.currentDatabase);
            if (source === "manual" || meta.credentialWarning) get().showToast({
                kind: meta.credentialWarning ? "warn" : "success",
                text: meta.credentialWarning ?? translate(get().language, "connection.success", {
                    version: meta.serverVersion || meta.kind,
                }),
            });
        }
        catch (e) {
            if (!stillCurrent()) return;
            const credentialMissing = String(e).includes("CREDENTIAL_REQUIRED");
            const credentialRejected = String(e).includes("CREDENTIAL_REJECTED");
            const message = translate(get().language, credentialMissing ? "workspace.noSavedSecret"
                : credentialRejected ? "workspace.savedSecretRejected" : "workspace.connectFailed");
            set(s => ({ restoreNotice: { ...s.restoreNotice, [id]: message } }));
            if (needsPassword)
                sessionPasswords.delete(id);
            // Automatic restoration never opens a global password dialog.
            if (source === "restore") return;
            if (String(e).includes("CREDENTIAL_REQUIRED") || String(e).includes("CREDENTIAL_REJECTED")) {
                set({ passwordPromptId: id });
                if (String(e).includes("CREDENTIAL_REJECTED"))
                    get().showToast({ kind: "warn", text: "保存的密码已失效，请重新输入" });
                return;
            }
            get().showToast({ kind: "error", text: String(e) });
            throw e;
        }
        finally {
            set((s) => ({ connecting: { ...s.connecting, [id]: false } }));
        }
    },
    rememberSessionPassword(id, password) {
        sessionPasswords.set(id, password);
    },
    closePasswordPrompt() {
        set({ passwordPromptId: undefined });
    },
    async disconnect(id) {
        assertConnectionIdle(get(), id);
        await api.disconnect(id);
        const meta = { ...get().meta };
        delete meta[id];
        const autocommit = { ...get().autocommit };
        delete autocommit[id];
        const catalogs = { ...get().catalogs };
        for (const catalog of Object.keys(catalogs)) {
            if (catalog.startsWith(`${id}\u0000`))
                delete catalogs[catalog];
        }
        // Reset the connection node so its children reload next time.
        const key = connKey(id);
        const nodes = { ...get().nodes };
        // Drop all descendant nodes.
        for (const k of Object.keys(nodes)) {
            if (k.startsWith(key + "/"))
                delete nodes[k];
        }
        if (nodes[key]) {
            nodes[key] = { ...nodes[key], childKeys: [], loaded: false, loading: false, expanded: false };
        }
        set(s => ({ meta, autocommit, catalogs, nodes,
            restoreNotice: { ...s.restoreNotice, [id]: translate(s.language, "workspace.connectionClosed") },
        }));
    },
    async setAutocommit(connId, enabled, database) {
        try {
            const commitsSession = enabled && get().autocommit[connId] === false;
            const session = get().meta[connId];
            await api.setAutocommit(connId, enabled, database);
            if (get().meta[connId] !== session) return;
            set((s) => ({ autocommit: { ...s.autocommit, [connId]: enabled } }));
            if (commitsSession) void get().refreshNode(connKey(connId), { silent: true, deep: true });
        } catch (e) {
            get().showToast({ kind: "error", text: String(e) });
        }
    },
    async commitSession(connId) {
        try {
            const session = get().meta[connId];
            await api.commitSession(connId);
            if (get().meta[connId] !== session) return;
            void get().refreshNode(connKey(connId), { silent: true, deep: true });
            get().showToast({ kind: "success", text: translate(get().language, "tx.committed") });
        }
        catch (e) {
            get().showToast({ kind: "error", text: String(e) });
        }
    },
    async rollbackSession(connId) {
        try {
            const session = get().meta[connId];
            await api.rollbackSession(connId);
            if (get().meta[connId] !== session) return;
            // Invalidate open inspectors. Keep drafts until explicitly discarded or saved.
            set(s => ({ tabs: s.tabs.map(tab => {
                if (tab.connId !== connId) return tab;
                if (tab.kind === "table") return { ...tab, dataRevision: (tab.dataRevision ?? 0) + 1 };
                if (tab.kind === "query" && tab.executions.length > 0) {
                    // Keep the snapshot for export. Never replay arbitrary SQL.
                    return { ...tab, rolledBack: true };
                }
                return tab;
            }) }));
            void get().refreshNode(connKey(connId), { silent: true, deep: true });
            get().showToast({ kind: "success", text: translate(get().language, "tx.rolledBack") });
        }
        catch (e) {
            get().showToast({ kind: "error", text: String(e) });
        }
    }
  };
};
