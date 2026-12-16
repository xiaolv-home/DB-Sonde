import { useImperativeHandle, useLayoutEffect, useRef, type Ref, type RefObject } from "react";
import type { ColumnMeta } from "../types";

export interface GridViewport {
  top: number;
  left: number;
  widths: Record<number, number>;
}

export type CaptureViewport = (next: ColumnMeta[]) => GridViewport | undefined;

/** 在新结果到达时取最新位置。列的顺序或类型变化时不能按旧索引套用宽度。 */
export function useGridViewport(
  container: RefObject<HTMLDivElement | null>,
  columns: ColumnMeta[],
  widths: GridViewport["widths"],
  capture?: Ref<CaptureViewport>,
  initial?: GridViewport,
) {
  const position = useRef({ top: initial?.top ?? 0, left: initial?.left ?? 0 });
  useImperativeHandle(capture, () => next => {
    const el = container.current;
    if (!el || next.length !== columns.length ||
      next.some((col, i) => col.name !== columns[i].name || col.typeName !== columns[i].typeName)) return;
    // 异步刷新返回时用户可能已经切页,隐藏容器读取到的 0 不代表实际位置。
    const visible = el.clientHeight && el.clientWidth;
    const scroll = visible ? { top: el.scrollTop, left: el.scrollLeft } : position.current;
    return { ...scroll, widths };
  }, [columns, container, widths]);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el || !initial) return;
    const restore = () => {
      if (!el.clientWidth || !el.clientHeight) return false;
      el.scrollLeft = initial.left;
      el.scrollTop = initial.top;
      return true;
    };
    if (restore()) return;
    const observer = new ResizeObserver(() => { if (restore()) observer.disconnect(); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [container, initial]);

  return (el: HTMLDivElement) => {
    if (!capture || !el.clientHeight || !el.clientWidth) return;
    position.current.top = el.scrollTop;
    position.current.left = el.scrollLeft;
  };
}
