import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { translate } from "../i18n";
import { api } from "../lib/api";
import type { GridSort } from "../lib/queryResultView";
import { RowPages, refreshLimit } from "../lib/rowPages";
import { buildDataQuery } from "../lib/sql";
import { useApp, type TableTab } from "../store/appStore";
import type { ColumnMeta, DbKind } from "../types";
import { ROW_H } from "./resultGridModel";
import { sameGridColumns, type CaptureViewport, type GridViewport } from "./useGridViewport";

type Mode = "reset" | "refresh" | "more";
interface Criteria {
  where: string;
  orderBy: GridSort[];
  pageSize: number;
  primaryKey: string[];
}

interface Page {
  rows: RowPages;
  columns: ColumnMeta[];
  criteria?: Criteria;
  hasMore: boolean;
  epoch: number;
  viewport?: GridViewport;
}

interface TableLoad {
  page: Page;
  pending?: Mode;
  error?: { message: string; mode: Mode };
}

/** 每个数据页独立协调请求。行、列、排序标记与滚动位置始终来自同一次成功的读取。 */
export function useTableRows(
  { connId, database, schema, table }: TableTab, kind: DbKind | undefined,
  { where, orderBy, pageSize, primaryKey }: Criteria, columnsReady: boolean, reloadKey: number,
) {
  const query = useMemo(() => ({ connId, database, schema, table, kind, where, orderBy, pageSize, primaryKey }),
    [connId, database, schema, table, kind, where, orderBy, pageSize, primaryKey]);
  const [state, setState] = useState<TableLoad>(() => ({
    page: { rows: new RowPages(), columns: [], epoch: 0, hasMore: false }, pending: "reset",
  }));
  const captureViewport = useRef<CaptureViewport>(null);
  const active = useRef<symbol | null>(null);
  const displayed = useRef(state.page);
  useLayoutEffect(() => {
    displayed.current = state.page;
    if (!state.pending) active.current = null;
  }, [state]);

  const load = useCallback(async (requested: Mode) => {
    const previous = displayed.current;
    const sameQuery = previous.criteria === query;
    // 翻页只能接在同一查询已显示的末尾，不能抢占重排、筛选或刷新。
    if (requested === "more" && (active.current || !sameQuery || !previous.hasMore)) return;
    const mode = sameQuery ? requested : "reset";
    const token = Symbol();
    active.current = token;
    setState({ page: previous, pending: mode });
    const { kind, connId, database, schema, table, where, orderBy, primaryKey, pageSize } = query;
    try {
      const refreshEnd = () => {
        const at = captureViewport.current?.(previous.columns);
        return refreshLimit(pageSize, previous.rows.length, at && Math.floor(at.top / ROW_H));
      };
      let rows = mode === "more" ? previous.rows : new RowPages();
      let columns = mode === "more" ? previous.columns : undefined;
      let end = mode === "refresh" ? refreshEnd() : rows.length + pageSize;
      let hasMore: boolean;
      do {
        const limit = end - rows.length;
        const sql = buildDataQuery(kind, database, schema, table, {
          where, orderBy, stableBy: primaryKey, limit: limit + 1, offset: rows.length,
        });
        const res = await api.runQuery(connId, database, sql, limit + 1);
        if (active.current !== token) return;
        if (columns && !sameGridColumns(res.columns, columns)) {
          throw new Error(translate(useApp.getState().language, "data.shapeChanged"));
        }
        columns ??= res.columns;
        rows = rows.append(res.rows.slice(0, limit));
        hasMore = res.rows.length > limit || res.truncated;
        // 刷新期间可能滚到更后面。先补足新视口再整批替换，避免短列表截断滚动位置。
        // 只读新增区间，上限为原来已加载的行数。换条件、列变化、触底时不再追读。
        if (mode !== "refresh" || !hasMore || rows.length < end || end >= previous.rows.length ||
            !sameGridColumns(previous.columns, columns)) break;
        end = refreshEnd();
      } while (rows.length < end);
      if (mode === "more") {
        setState({ page: { ...previous, rows, hasMore } });
      } else {
        // 等待中仍可横向滚动、调整列宽。换条件只回到首行，刷新保留两轴。
        const current = captureViewport.current?.(columns);
        const viewport = current && mode === "reset" ? { ...current, top: 0 } : current;
        setState({ page: {
          rows, columns, criteria: query, hasMore, viewport, epoch: previous.epoch + 1,
        } });
      }
      return true;
    } catch (error) {
      if (active.current !== token) return;
      setState({ page: previous, error: { message: String(error), mode } });
    }
  }, [query]);

  // 条件与刷新计数同一帧发生变化时只发一次。切换可见性不会使后台请求失效。
  useLayoutEffect(() => {
    if (columnsReady) void load("refresh");
    return () => { active.current = null; };
  }, [columnsReady, load, reloadKey]);

  return {
    page: state.page, error: state.error, captureViewport, load,
    loading: state.pending === "reset" || state.pending === "refresh",
    loadingMore: state.pending === "more",
    matchesCriteria: state.page.criteria === query,
  };
}
