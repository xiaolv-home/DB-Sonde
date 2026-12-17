import { translate, type Language } from "../i18n";
import type { ColumnInfo, ConnectionConfig, RoutineInfo, TableInfo } from "../types";
import type { TreeNode } from "./appTypes";
import { connKey } from "./stateKeys";
import { orderChildKeys } from "./treePreferences";
export function folderLabel(language: Language, kind: NonNullable<TreeNode["folderType"]>, count: number | undefined): string {
    return `${translate(language, `folder.${kind}`)} (${count ?? "—"})`;
}
export function connectionNode(cfg: ConnectionConfig): TreeNode {
    return {
        key: connKey(cfg.id),
        kind: "connection",
        label: cfg.name,
        connId: cfg.id,
        childKeys: [],
        hasChildren: true,
        loaded: false,
        loading: false,
        expanded: false,
    };
}
export function buildNamespaceChildren(parentKey: string, connId: string, database: string, schema: string, tables: TableInfo[] | undefined, routines: RoutineInfo[] | undefined, language: Language, nodeOrder: Record<string, string[]> = {}): {
    nodes: Record<string, TreeNode>;
    childKeys: string[];
} {
    const nodes: Record<string, TreeNode> = {};
    const tableKeys: string[] = [];
    const viewKeys: string[] = [];
    const procedureKeys: string[] = [];
    const functionKeys: string[] = [];
    for (const t of tables ?? []) {
        const isView = t.kind === "view";
        const key = `${parentKey}/t:${t.name}`;
        nodes[key] = {
            key,
            kind: isView ? "view" : "table",
            label: t.name,
            connId,
            database,
            schema,
            table: t.name,
            objectInfo: t,
            childKeys: [],
            hasChildren: true,
            loaded: false,
            loading: false,
            expanded: false,
        };
        (isView ? viewKeys : tableKeys).push(key);
    }
    for (const routine of routines ?? []) {
        const key = `${parentKey}/r:${routine.kind}:${routine.name}`;
        nodes[key] = {
            key,
            kind: routine.kind,
            label: routine.name,
            connId,
            database,
            schema,
            routineInfo: routine,
            detail: routine.returnType ?? routine.language ?? undefined,
            childKeys: [],
            hasChildren: false,
            loaded: true,
            loading: false,
            expanded: false,
        };
        (routine.kind === "procedure" ? procedureKeys : functionKeys).push(key);
    }
    const childKeys: string[] = [];
    const makeFolder = (kind: "tables" | "views" | "procedures" | "functions", keys: string[]) => {
        const key = `${parentKey}/f:${kind}`;
        const orderedKeys = orderChildKeys(key, keys, nodeOrder);
        const loaded = (kind === "tables" || kind === "views" ? tables : routines) !== undefined;
        nodes[key] = {
            key,
            kind: "folder",
            label: folderLabel(language, kind, loaded ? orderedKeys.length : undefined),
            connId,
            database,
            schema,
            folderType: kind,
            childKeys: orderedKeys,
            hasChildren: orderedKeys.length > 0,
            loaded,
            loading: false,
            expanded: kind === "tables" && orderedKeys.length > 0 && orderedKeys.length <= 40,
        };
        childKeys.push(key);
    };
    makeFolder("tables", tableKeys);
    makeFolder("views", viewKeys);
    makeFolder("procedures", procedureKeys);
    makeFolder("functions", functionKeys);
    return { nodes, childKeys };
}
export function columnNodes(tableKey: string, connId: string, database: string, schema: string, table: string, cols: ColumnInfo[], language: Language): {
    nodes: Record<string, TreeNode>;
    childKeys: string[];
} {
    const nodes: Record<string, TreeNode> = {};
    const childKeys: string[] = [];
    for (const c of cols) {
        const key = `${tableKey}/col:${c.name}`;
        nodes[key] = {
            key,
            kind: "column",
            label: c.name,
            connId,
            database,
            schema,
            table,
            detail: c.dataType + (c.nullable ? "" : ` · ${translate(language, "tree.notNull")}`),
            isPk: c.isPrimaryKey,
            childKeys: [],
            hasChildren: false,
            loaded: true,
            loading: false,
            expanded: false,
        };
        childKeys.push(key);
    }
    return { nodes, childKeys };
}
