import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import type { ColumnMeta } from "../types";
import { useGridVisible } from "./GridWindowContext";

export interface GridViewport {
  top: number;
  rowHeight: number;
  left: number;
  widths: Record<number, number>;
}

export function sameGridColumns(a: ColumnMeta[], b: ColumnMeta[]) {
  return a === b || (a.length === b.length &&
    a.every((col, i) => col.name === b[i].name && col.typeName === b[i].typeName));
}

export type CaptureViewport = (next: ColumnMeta[]) => GridViewport | undefined;

/** 在新结果到达时取最新位置。列的顺序或类型变化时不能按旧索引套用宽度。 */
export function useGridViewport(
  container: RefObject<HTMLDivElement | null>,
  columns: ColumnMeta[],
  widths: GridViewport["widths"],
  rowHeight: number,
  capture?: Ref<CaptureViewport>,
  initial?: GridViewport,
) {
  const visible = useGridVisible();
  // Preserve a fractional row anchor across density changes, including background tabs.
  const position = useRef({ top: initial?.top ?? 0, left: initial?.left ?? 0, rowHeight: initial?.rowHeight ?? rowHeight });
  useImperativeHandle(capture, () => next => {
    const el = container.current;
    if (!el || !sameGridColumns(next, columns)) return;
    // 异步刷新返回时用户可能已经切页,隐藏容器读取到的 0 不代表实际位置。
    const scroll = el.clientHeight && el.clientWidth ? { top: el.scrollTop, left: el.scrollLeft, rowHeight } : position.current;
    return { ...scroll, widths };
  }, [columns, container, widths, rowHeight]);

  const track = !!capture;
  const remember = useCallback((el: HTMLDivElement) => {
    if (!track || !el.clientHeight || !el.clientWidth) return;
    position.current.top = el.scrollTop;
    position.current.left = el.scrollLeft;
    position.current.rowHeight = rowHeight;
  }, [track, rowHeight]);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el || !visible || !track) return;
    // 在虚拟窗口测量前恢复。后台收到的新页要等到显示时才能写入偏移量。
    const restore = () => {
      if (!el.clientWidth || !el.clientHeight) return false;
      el.scrollLeft = position.current.left;
      const anchor = position.current;
      el.scrollTop = anchor.rowHeight === rowHeight ? anchor.top : Math.round(anchor.top * rowHeight / anchor.rowHeight);
      remember(el);
      return true;
    };
    let observer: ResizeObserver | undefined;
    if (!restore()) {
      observer = new ResizeObserver(() => { if (restore()) observer?.disconnect(); });
      observer.observe(el);
    }
    return () => {
      observer?.disconnect();
      // 切页可能早于最后一个 scroll 事件。在父元素隐藏前再取一次实际位置。
      remember(el);
    };
  }, [container, visible, track, remember, rowHeight]);

  return remember;
}

// 每个查询或存储过程标签独立保存最近的布局，不持有结果行或编辑状态。
const MAX_RESULT_LAYOUTS = 8;
type ResultLayout = { columns: ColumnMeta[]; viewport: GridViewport };

export function useResultViewport(key: string, columns?: ColumnMeta[]) {
  const [layouts] = useState(() => new Map<string, ResultLayout>());
  return useMemo(() => {
    if (!columns?.length) return {};
    const saved = layouts.get(key);
    const initialViewport = saved && sameGridColumns(saved.columns, columns) ? saved.viewport : undefined;
    // React 19 在网格卸载前清理回调 ref，此时仍可取得最后一次滑动和调宽后的实际位置。
    const captureViewport = (capture: CaptureViewport | null) => {
      if (!capture) return;
      return () => {
        const viewport = capture(columns);
        if (!viewport) return;
        layouts.delete(key);
        layouts.set(key, { columns, viewport });
        if (layouts.size > MAX_RESULT_LAYOUTS) layouts.delete(layouts.keys().next().value!);
      };
    };
    return { initialViewport, captureViewport };
  }, [key, columns, layouts]);
}
