import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { DashboardTableOptions } from "../domain";
import type { TableColumnSpec } from "../pivot";

type Edge = "column" | "headerHeight" | "rowHeight";
type Drag = {
  node: HTMLDivElement;
  id: number;
  edge: Edge;
  start: number;
  size: number;
  divisor: number;
  key?: string;
  listeners: AbortController;
};

function hit(event: PointerEvent<HTMLDivElement>) {
  const cell = (event.target as Element).closest<HTMLTableCellElement>("td, th");
  if (!cell || cell.classList.contains("dash-dt-pad") || cell.closest("tfoot")) return;
  const rect = cell.getBoundingClientRect();
  const margin = event.pointerType === "touch" ? 9 : 5;
  if (cell.dataset.column && rect.right - event.clientX <= margin) return { cell, edge: "column" } as const;
  if (rect.bottom - event.clientY <= margin) {
    return { cell, edge: cell.tagName === "TH" ? "headerHeight" : "rowHeight" } as const;
  }
}

function sizeAt(drag: Drag, event: PointerEvent<HTMLDivElement>) {
  const horizontal = drag.edge === "column";
  const delta = (horizontal ? event.clientX : event.clientY) - drag.start;
  if (Math.abs(delta) < 2) return drag.size;
  return Math.max(horizontal ? 40 : 20, Math.min(horizontal ? 800 : 100, Math.round(drag.size + delta / drag.divisor)));
}

/** 在表格里预览，松开时才写一次看板。捕获在滚动容器上，虚拟列滚出窗口也能收尾。 */
export function useTableResize(
  columns: TableColumnSpec[], options: DashboardTableOptions,
  commit?: (patch: Partial<DashboardTableOptions>) => void,
) {
  const drag = useRef<Drag | undefined>(undefined);
  const [draft, setDraft] = useState<Partial<DashboardTableOptions>>();
  const cancel = () => {
    const current = drag.current;
    if (!current) return;
    drag.current = undefined;
    current.listeners.abort();
    setDraft(undefined);
    const { node, id } = current;
    delete node.dataset.resize;
    if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
  };

  useEffect(() => () => drag.current?.listeners.abort(), []);

  const changeAt = (current: Drag, event: PointerEvent<HTMLDivElement>) => {
    const size = sizeAt(current, event);
    if (size === current.size) return;
    if (current.edge === "column") return { columnWidths: { ...options.columnWidths, [current.key!]: size } };
    return { [current.edge]: size };
  };

  const handlers = commit && {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 || drag.current) return;
      const target = hit(event);
      if (!target) return;
      const { cell, edge } = target;
      const node = event.currentTarget;
      event.preventDefault();
      event.stopPropagation();
      const listeners = new AbortController();
      node.setPointerCapture(event.pointerId);
      window.addEventListener("blur", cancel, { signal: listeners.signal });
      window.addEventListener("keydown", (key) => {
        if (key.key === "Escape") {
          key.stopPropagation();
          cancel();
        }
      }, { capture: true, signal: listeners.signal });
      node.dataset.resize = edge;
      const horizontal = edge === "column";
      const scale = node.getBoundingClientRect().width / (node.offsetWidth || 1) || 1;
      const headerRows = edge === "headerHeight" ? (cell.parentNode as HTMLTableRowElement).sectionRowIndex + cell.rowSpan : 1;
      drag.current = {
        node, listeners, id: event.pointerId, edge, start: horizontal ? event.clientX : event.clientY,
        size: horizontal ? cell.offsetWidth : Math.round(cell.offsetHeight / cell.rowSpan),
        divisor: scale * headerRows, key: columns[Number(cell.dataset.column)]?.key,
      };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (current) {
        if (current.id === event.pointerId) setDraft(changeAt(current, event));
        return;
      }
      const edge = hit(event)?.edge;
      const data = event.currentTarget.dataset;
      if (edge === data.resize) return;
      if (edge) data.resize = edge;
      else delete data.resize;
    },
    onPointerLeave(event: PointerEvent<HTMLDivElement>) {
      if (!drag.current) delete event.currentTarget.dataset.resize;
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.id !== event.pointerId) return;
      const change = changeAt(current, event);
      cancel();
      if (change) commit(change);
    },
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
  };
  return { draft, handlers };
}
