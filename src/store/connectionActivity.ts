import { translate } from "../i18n";
import { hasRunningTask } from "../lib/workspaceSession";
import type { AppState, TreeNode, WorkspaceTab } from "./appTypes";

export function assertConnectionIdle(state: AppState, id: string) {
    if (state.connecting[id] || state.tabs.some(tab =>
        tab.connId === id && (hasRunningTask(tab) || state.dirtyTabs[tab.id]))) {
        throw new Error(translate(state.language, "connection.busy"));
    }
}

/** An object name alone is not unique. A procedure can share its name with a table. */
export function referencesObject(tab: WorkspaceTab, node: TreeNode) {
    if (tab.connId !== node.connId || tab.database !== node.database) return false;
    if (node.kind === "database") return true;
    if (tab.kind !== "table" && tab.kind !== "routine") return false;
    if (tab.schema !== (node.schema ?? "")) return false;
    if (tab.kind === "routine") return tab.routineKind === node.kind && tab.routineName === node.label;
    return (node.kind === "table" || node.kind === "view") && tab.table === (node.table ?? node.label);
}

export function dropBlocked(state: AppState, node: TreeNode) {
    return state.tabs.some(tab => referencesObject(tab, node) && (hasRunningTask(tab) || state.dirtyTabs[tab.id]));
}
