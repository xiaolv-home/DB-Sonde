/* 数据集编辑器取元数据的几个 hook:库列表、表列表、表的列(按「连接+库」缓存)。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";

import { createRequestScope } from "../../lib/requestScope";
import type { DbKind, QueryResult } from "../../types";
import type { Dataset } from "./domain";
import { previewDataset } from "./service";

export interface TableItem { name: string; comment?: string }

export function useDatabases(connId: string): string[] {
  const [databases, setDatabases] = useState<string[]>([]);
  useEffect(() => {
    setDatabases([]);
    if (!connId) return;
    let live = true;
    void api.listDatabases(connId)
      .then((list) => { if (live) setDatabases(list); })
      .catch(() => { if (live) setDatabases([]); });
    return () => { live = false; };
  }, [connId]);
  return databases;
}

/** null = 还在读 */
export function useTables(connId: string, database: string | undefined): TableItem[] | null {
  const [tables, setTables] = useState<TableItem[] | null>(null);
  useEffect(() => {
    if (!connId) { setTables([]); return; }
    setTables(null);
    let live = true;
    void api.listTables(connId, database ?? "", "")
      .then((list) => { if (live) setTables(list.map((t) => ({ name: t.name, comment: t.comment ?? undefined }))); })
      .catch(() => { if (live) setTables([]); });
    return () => { live = false; };
  }, [connId, database]);
  return tables;
}

/**
 * 表的列。关联要用,自动推断也要用,所以按「连接+库+表」缓存在一处。
 *
 * load 返回列本身,而不只是塞进缓存:推断关联字段就发生在选中表的那一刻,那时
 * setState 还没回来,读缓存只会读到空的 —— 于是「自动推断」什么都推不出来。
 */
export function useTableColumns(connId: string, database: string | undefined) {
  // A request started by another connection/database can only touch its own cache.
  const cache = useMemo(() => ({
    connId, database, names: Object.create(null) as Record<string, string[]>,
    pending: new Map<string, Promise<string[]>>(),
  }), [connId, database]);
  const [snapshot, setSnapshot] = useState({ cache, columns: cache.names });
  const current = useRef(cache);
  useLayoutEffect(() => { current.current = cache; }, [cache]);
  const load = useCallback((table: string): Promise<string[]> => {
    if (!cache.connId || !table) return Promise.resolve([]);
    if (cache.names[table]) return Promise.resolve(cache.names[table]);
    const running = cache.pending.get(table);
    if (running) return running;
    const work = api.listColumns(cache.connId, cache.database ?? "", "", table)
      .then(list => {
        const names = list.map(c => c.name);
        if (current.current !== cache) return [];
        cache.names = Object.assign(Object.create(null), cache.names, { [table]: names });
        setSnapshot({ cache, columns: cache.names });
        return names;
      })
      .catch(() => [] as string[])
      .finally(() => cache.pending.delete(table));
    cache.pending.set(table, work);
    return work;
  }, [cache]);
  const columns = snapshot.cache === cache ? snapshot.columns : cache.names;
  return { columns, load };
}

interface Preview {
  key: string;
  result?: QueryResult;
  error?: string;
  loading: boolean;
}

export function useDatasetPreview(draft: Dataset, kind: DbKind | undefined, key: string, auto: boolean) {
  const current = useRef(draft);
  const [requests] = useState(createRequestScope);
  const [data, setData] = useState<Preview>({ key, loading: false });
  const timer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => { current.current = draft; }, [draft]);
  const runPreview = useCallback(() => {
    window.clearTimeout(timer.current);
    const request = requests.begin("preview");
    setData(previous => previous.key === key ? { ...previous, loading: true } : { key, loading: true });
    previewDataset(current.current, kind, 50)
      .then(result => {
        if (request.isCurrent()) setData({ key, result, loading: false });
      })
      .catch(error => {
        if (request.isCurrent()) setData({ key, error: String(error).replace(/^Error:\s*/, ""), loading: false });
      })
      .finally(request.finish);
  }, [key, kind, requests]);
  useLayoutEffect(() => {
    setData({ key, loading: false });
    if (auto) timer.current = window.setTimeout(runPreview, 800);
    return () => {
      window.clearTimeout(timer.current);
      requests.invalidate();
    };
  }, [key, runPreview, requests, auto]);
  const preview: Preview = data.key === key ? data : { key, loading: false };
  return { runPreview, preview };
}
