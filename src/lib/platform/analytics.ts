import { invoke } from "@tauri-apps/api/core";
import type { QueryResult } from "../../types";
import type { DashboardDocument } from "../../features/dashboard/domain";
import type { Dataset } from "../../features/datasets/domain";
import type { DatasetQueryFilter } from "../../features/dashboard/query";
import { inTauri, mockApi } from "../mockBackend";

export const analyticsApi = {
  runReadOnlyQuery: (
    connId: string,
    database: string | undefined,
    sql: string,
    maxRows?: number,
    filters: DatasetQueryFilter[] = [],
    /** 超时秒数。不传按后端默认 30 秒(看板交互);AI 分析这类后台活自己传大的。 */
    timeoutSecs?: number,
  ) =>
    inTauri
      ? invoke<QueryResult>("run_read_only_query", {
          connId,
          database: database || null,
          sql,
          maxRows: maxRows ?? null,
          filters,
          timeoutSecs: timeoutSecs ?? null,
        })
      : mockApi.runReadOnlyQuery(connId, sql, filters),

  /** 看板存盘的文件路径(仅桌面端)。界面上用来回答「保存的东西在哪」。 */
  dashboardStoragePath: (): Promise<string> =>
    inTauri ? invoke<string>("dashboard_storage_path") : Promise.resolve("浏览器本地存储(开发模式)"),

  listDashboards: () =>
    inTauri ? invoke<DashboardDocument[]>("list_dashboards") : mockApi.listDashboards(),

  saveDashboard: (document: DashboardDocument) =>
    inTauri
      ? invoke<DashboardDocument>("save_dashboard", { document })
      : mockApi.saveDashboard(document),

  publishDashboard: (document: DashboardDocument) =>
    inTauri
      ? invoke<DashboardDocument>("publish_dashboard", { document })
      : mockApi.publishDashboard(document),

  listDashboardVersions: (id: string) =>
    inTauri
      ? invoke<DashboardDocument[]>("list_dashboard_versions", { id })
      : mockApi.listDashboardVersions(id),

  deleteDashboard: (id: string) =>
    inTauri ? invoke<void>("delete_dashboard", { id }) : mockApi.deleteDashboard(id),

  listDatasets: () =>
    inTauri ? invoke<Dataset[]>("list_datasets") : mockApi.listDatasets(),
  saveDataset: (dataset: Dataset) =>
    inTauri ? invoke<Dataset>("save_dataset", { dataset }) : mockApi.saveDataset(dataset),
  deleteDataset: (id: string) =>
    inTauri ? invoke<void>("delete_dataset", { id }) : mockApi.deleteDataset(id),
};
