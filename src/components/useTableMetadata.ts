import { useApp } from "../store/appStore";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { explainMetadataFailure } from "../lib/metadataFailure";
import type { TableTab } from "../store/appTypes";
import type { ColumnInfo } from "../types";

export type TableSection = "data" | "columns" | "indexes" | "properties" | "ddl";

interface Reply<T> {
  read: () => Promise<T>;
  revision: number;
  value?: T;
  error?: string;
}

/** 每项独立完成。刷新期间保留同一对象的上次结果,过期响应不能覆盖新结果。 */
function useMetadataPart<T>(read: () => Promise<T>, revision: number, enabled: boolean) {
  const [reply, setReply] = useState<Reply<T>>();
  const previous = reply?.read === read ? reply : undefined;
  const loading = enabled && previous?.revision !== revision;
  useEffect(() => {
    if (!loading) return;
    let current = true;
    read().then(value => {
      if (current) setReply({ read, revision, value });
    }, reason => {
      if (current) setReply(last => ({
        read, revision, error: String(reason), value: last?.read === read ? last.value : undefined,
      }));
    });
    return () => { current = false; };
  }, [read, revision, loading]);
  return { loading, value: previous?.value, error: enabled && !loading ? previous?.error : undefined };
}

const EMPTY_COLUMNS: ColumnInfo[] = [];

export function useTableMetadata(tab: TableTab, section: TableSection, dataRevision: number, structureRevision: number) {
  const { connId, database, schema, table, objectKind, objectInfo } = tab;
  const readColumns = useCallback(() => api.listColumns(connId, database, schema, table),
    [connId, database, schema, table]);
  const readIndexes = useCallback(() => api.listIndexes(connId, database, schema, table),
    [connId, database, schema, table]);
  const readInfo = useCallback(async () => {
    const start = useApp.getState().tabs.find(item => item.id === tab.id);
    const expected = start?.kind === "table" ? start.objectInfo : undefined;
    const items = await api.listTables(connId, database, schema, table);
    const fresh = items.find(item => item.name === table && item.kind === objectKind);
    if (!fresh) throw new Error("Table metadata unavailable");
    return { expected, fresh };
  }, [tab.id, connId, database, schema, table, objectKind]);
  const readDdl = useCallback(() => api.getObjectDdl(connId, database, schema, table, objectKind),
    [connId, database, schema, table, objectKind]);

  // 数据页先取列定义以确定翻页顺序。标题和索引随后独立加载,不阻塞首屏数据。
  const columns = useMetadataPart(readColumns, structureRevision, true);
  const revision = dataRevision + structureRevision;
  const indexes = useMetadataPart(readIndexes, revision, !columns.loading);
  // 从树打开时可直接使用表信息。恢复的标签只有名称,明确的 null 则表示没有注释。
  const lookup = revision > 0 || objectInfo?.comment === undefined;
  const details = useMetadataPart(readInfo, revision, lookup && !columns.loading);
  const publishTableInfo = useApp(state => state.publishTableInfo);
  useEffect(() => {
    if (details.value && !details.loading && !details.error) {
      publishTableInfo(tab.id, details.value.expected, details.value.fresh);
    }
  }, [details.value, details.loading, details.error, tab.id, publishTableInfo]);
  const info = objectInfo ?? details.value?.fresh;
  const ddl = useMetadataPart(readDdl, revision, section === "ddl");

  const failures = [columns.error, indexes.error, ddl.error, details.error];
  const failed = failures.flatMap((message, i) => message ? [i] : []);
  const reason = failures.find(Boolean);
  const error = failed.length === failures.length ? reason : undefined;
  const notice = reason && !error ? explainMetadataFailure(failed, reason, objectKind) : undefined;

  return {
    columns: columns.value ?? EMPTY_COLUMNS,
    columnsReady: !columns.loading,
    indexes: indexes.value,
    info,
    ddl: ddl.value ?? "",
    loading: columns.loading || (section === "indexes" && indexes.loading && !indexes.value)
      || (section === "properties" && details.loading && !info)
      || (section === "ddl" && ddl.loading && !ddl.value),
    error, notice,
  };
}
