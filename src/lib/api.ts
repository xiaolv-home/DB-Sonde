import { workspaceApi } from "./platform/workspace";
import { analyticsApi } from "./platform/analytics";
import { pythonApi } from "./platform/python";
import { invoke } from "@tauri-apps/api/core";
import type {
  ColumnInfo,
  ConnectionConfig,
  ConnectionMeta,
  IndexInfo,
  QueryResult,
  RoutineInfo,
  TableInfo,
  UpdateCellRequest,
} from "../types";
import { inTauri, mockApi } from "./mockBackend";

/** 能从对象树上删除的东西。PostgreSQL 的物化视图也传 view,后端会自己认出来。 */
export type DropObjectKind = "database" | "table" | "view" | "procedure" | "function";

/** 表结构页双击改的东西:注释,或者列的数据类型 */
export type ColumnChange = { kind: "comment"; text: string } | { kind: "type"; to: string };
export interface ColumnChangePlan {
  /** 确认后会执行的语句 */
  sql: string;
  /** 改类型时检查了多少行非空数据 */
  checkedRows?: number | null;
  /** 有转不过去的数据:多少行、几个例子和原因。有它就不能改 */
  problem?: { badRows: number; samples: { value: string; why: string }[] } | null;
  normalizedType?: string | null;
}
type ColumnTarget = { connId: string; database: string; schema?: string; table: string; column?: string | null };


/** Typed wrappers around the Rust command layer.
 *  Outside Tauri (plain browser during UI dev) they fall back to a mock. */
export const api = {
  getRoutineDetails: (connId: string, database: string, schema: string, name: string, kind: string) => invoke<import("../types").RoutineDetails>("get_routine_details", { connId, database, schema, name, kind }),
  executeRoutine: (connId: string, database: string, schema: string, name: string, kind: string, values: (string | null)[]) => invoke<QueryResult>("execute_routine", { connId, database, schema, name, kind, values }),
  // 监控中心(见 src-tauri/src/monitor.rs):先看页面准不准嵌入,不准就开独立窗口
  monitorProbe: (url: string) => inTauri
    ? invoke<{ embeddable: boolean; reason?: string | null }>("monitor_probe", { url })
    : Promise.resolve({ embeddable: true, reason: null }),
  monitorOpenWindow: (id: string, url: string, title: string) => invoke<void>("monitor_open_window", { id, url, title }),
  loadSemanticCatalog: () => inTauri ? invoke<unknown>("load_semantic_catalog") : Promise.resolve(null),
  listConnections: () =>
    inTauri ? invoke<ConnectionConfig[]>("list_connections") : mockApi.listConnections(),

  saveConnection: (config: ConnectionConfig) =>
    inTauri
      ? invoke<ConnectionConfig>("save_connection", { config })
      : mockApi.saveConnection(config),

  deleteConnection: (id: string) =>
    inTauri ? invoke<void>("delete_connection", { id }) : mockApi.deleteConnection(id),

  testConnection: (config: ConnectionConfig, password: string | null) =>
    inTauri ? invoke<string>("test_connection", { config, password }) : mockApi.testConnection(),

  connect: (id: string, password: string | null) =>
    inTauri ? invoke<ConnectionMeta>("connect", { id, password }) : mockApi.connect(id),

  disconnect: (id: string) =>
    inTauri ? invoke<void>("disconnect", { id }) : mockApi.disconnect(),

  listDatabases: (connId: string) =>
    inTauri ? invoke<string[]>("list_databases", { connId }) : mockApi.listDatabases(),

  listSchemas: (connId: string, database: string) =>
    inTauri ? invoke<string[]>("list_schemas", { connId, database }) : mockApi.listSchemas(),

  listTables: (connId: string, database: string, schema: string, table?: string) =>
    inTauri
      ? invoke<TableInfo[]>("list_tables", { connId, database, schema, table: table ?? null })
      : mockApi.listTables().then(items => table == null ? items : items.filter(item => item.name === table)),

  listColumns: (connId: string, database: string, schema: string, table: string) =>
    inTauri
      ? invoke<ColumnInfo[]>("list_columns", { connId, database, schema, table })
      : mockApi.listColumns(connId, database, schema, table),

  listRoutines: (connId: string, database: string, schema: string) =>
    inTauri
      ? invoke<RoutineInfo[]>("list_routines", { connId, database, schema })
      : mockApi.listRoutines(),

  listIndexes: (connId: string, database: string, schema: string, table: string) =>
    inTauri
      ? invoke<IndexInfo[]>("list_indexes", { connId, database, schema, table })
      : mockApi.listIndexes(table),

  getObjectDdl: (
    connId: string,
    database: string,
    schema: string,
    table: string,
    objectKind: string,
  ) =>
    inTauri
      ? invoke<string>("get_object_ddl", { connId, database, schema, table, objectKind })
      : mockApi.getObjectDdl(table, objectKind),

  runQuery: (connId: string, database: string | undefined, sql: string, maxRows?: number, runId?: string, timeoutSecs?: number) =>
    inTauri
      ? invoke<QueryResult>("run_query", {
          connId,
          database: database || null,
          sql,
          maxRows: maxRows ?? null,
          runId: runId ?? null,
          timeoutSecs: timeoutSecs ?? null,
        })
      : mockApi.runQuery(connId, sql),
  /** 停止编辑器里正在跑的语句。true = 数据库已取消;false = 没找到(已跑完)或这种库不支持服务器端取消。 */
  cancelQuery: (connId: string, database: string | undefined, runId: string) =>
    inTauri ? invoke<boolean>("cancel_query", { connId, database: database || null, runId }) : Promise.resolve(false),

  previewDropObject: (request: { connId: string; objectKind: DropObjectKind; database: string; schema?: string; table?: string }) =>
    inTauri ? invoke<string>("preview_drop_object", request) : Promise.reject(new Error("删除对象仅支持桌面端真实连接")),
  dropObject: (request: { connId: string; objectKind: DropObjectKind; database: string; schema?: string; table?: string; confirmation: string }) =>
    inTauri ? invoke<void>("drop_object", request) : Promise.reject(new Error("删除对象仅支持桌面端真实连接")),

  ...workspaceApi,

  planColumnChange: (target: ColumnTarget, change: ColumnChange) =>
    inTauri ? invoke<ColumnChangePlan>("plan_column_change", { ...target, column: target.column ?? null, change })
      : Promise.reject(new Error("改表结构仅支持桌面端真实连接")),
  applyColumnChange: (target: ColumnTarget, change: ColumnChange) =>
    inTauri ? invoke<void>("apply_column_change", { ...target, column: target.column ?? null, change })
      : Promise.reject(new Error("改表结构仅支持桌面端真实连接")),

  listProcesses: (connId: string) =>
    inTauri ? invoke<QueryResult>("list_processes", { connId }) : Promise.resolve({ columns: [], rows: [], elapsedMs: 0, truncated: false } as QueryResult),

  killProcess: (connId: string, id: number) =>
    inTauri ? invoke<void>("kill_process", { connId, id }) : Promise.resolve(),

  ...analyticsApi,

  updateCell: (request: UpdateCellRequest) =>
    inTauri
      ? invoke<number>("update_cell", { request })
      : mockApi.updateCell(request),

  /** 一批写语句跑在同一笔事务里 —— 中途失败整笔回滚,不留半拉状态。 */
  /** expectRows[i] = 第 i 条必须正好影响这么多行,对不上整批撤销;null / 不传 = 不核对。 */
  runStatements: (connId: string, database: string | undefined, statements: string[], expectRows?: (number | null)[]) =>
    inTauri
      ? invoke<number>("run_statements", { connId, database: database || null, statements, expectRows: expectRows ?? null })
      : mockApi.runStatements(connId, statements, expectRows),

  applyCellEdits: (edits: UpdateCellRequest[]) =>
    inTauri
      ? invoke<number>("apply_cell_edits", { edits })
      : mockApi.applyCellEdits(edits),

  setAutocommit: (connId: string, enabled: boolean, database?: string) =>
    inTauri ? invoke<void>("set_autocommit", { connId, enabled, database: database ?? null }) : Promise.resolve(),

  commitSession: (connId: string) =>
    inTauri ? invoke<void>("commit_session", { connId }) : Promise.resolve(),

  rollbackSession: (connId: string) =>
    inTauri ? invoke<void>("rollback_session", { connId }) : Promise.resolve(),

  saveExport: (suggestedName: string, format: "csv" | "json" | "xlsx" | "svg" | "png" | "gif" | "mp4" | "html", content: string) =>
    invoke<string>("save_export", { suggestedName, format, content }),

  createDemo: () =>
    inTauri ? invoke<ConnectionConfig>("create_demo") : mockApi.createDemo(),

  ...pythonApi,
};
export type { PyLintIssue, PyCompletion, PyStatus, PyFile } from "./platform/python";
