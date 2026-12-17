import { useEffect, useRef, type PointerEvent as ReactPointer } from "react";
import type { DashboardWidget } from "../domain";
import { arrange, selectedCards, type LayoutEdit } from "../studio/arrange";

type Handler = {
  widgets: DashboardWidget[];
  selected: string[];
  preview: boolean;
  select: (ids: string[]) => void;
  toggle: (id: string, add: boolean) => void;
  commit: (ids: string[], delta: LayoutEdit) => void;
};

const additive = (e: ReactPointer) => e.shiftKey || e.metaKey || e.ctrlKey;

/** Draw lightweight grid previews. No React updates, chart resizes or writes
 * to history during pointer movement. All gesture exits share one cleanup. */
export function useCanvasGesture({ widgets, selected, preview, select, toggle, commit }: Handler) {
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), [preview, widgets]);

  return (event: ReactPointer<HTMLElement>, card?: DashboardWidget, resize = false) => {
    if (preview || event.button !== 0 || cancel.current) return;
    if (!card && event.target !== event.currentTarget) return;
    if (!resize && (event.target as HTMLElement).closest("button, input, select, a")) return;
    const grid = event.currentTarget.closest<HTMLElement>(".dash-tab-grid, .dash-canvas");
    const scroll = grid?.closest<HTMLElement>(".dash-tab-content, .dash-canvas-shell");
    if (!grid || !scroll) return;
    event.preventDefault();
    event.stopPropagation();
    grid.closest<HTMLElement>(".dashboard-workspace")?.focus({ preventScroll: true });
    if (card && !resize && additive(event)) { toggle(card.id, true); return; }
    const ids = !card ? [] : !resize && selected.includes(card.id) ? selected : [card.id];
    const cards = selectedCards(widgets, ids);
    const rect = grid.getBoundingClientRect();
    const css = getComputedStyle(grid);
    const scale = rect.width / (grid.offsetWidth || rect.width);
    const gapX = parseFloat(css.columnGap) || 0, gapY = parseFloat(css.rowGap) || 0;
    const left = parseFloat(css.paddingLeft) || 0, top = parseFloat(css.paddingTop) || 0;
    const pitch = (grid.clientWidth - left - (parseFloat(css.paddingRight) || 0) + gapX) / 12;
    const row = (parseFloat(css.gridAutoRows) || 60) + gapY;
    const { clientX: startX, clientY: startY, pointerId } = event;
    const startScroll = scroll.scrollTop;
    const startLeft = scroll.scrollLeft;
    const ghosts: HTMLElement[] = [];
    let frame = 0, dragged = false, x = startX, y = startY;
    let delta = { dx: 0, dy: 0, resize };
    let hits: string[] = [];
    const box = (i: number, x: number, y: number, w: number, h: number, label: string) => {
      if (!ghosts[i]) {
        const el = window.document.createElement("div");
        el.className = "st-snap-box" + (card ? "" : " marquee");
        el.setAttribute("aria-hidden", "true");
        grid.appendChild(el);
        ghosts.push(el);
      }
      const el = ghosts[i];
      el.style.transform = "translate(" + x + "px," + y + "px)";
      el.style.width = w + "px";
      el.style.height = h + "px";
      if (el.dataset.label !== label) el.dataset.label = label;
    };

    function draw() {
      frame = 0;
      if (!grid || !scroll) return;
      const dx = (x - startX) / scale + scroll.scrollLeft - startLeft;
      const dy = (y - startY) / scale + scroll.scrollTop - startScroll;
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 4) return;
      dragged = true;
      grid.classList.add("st-dragging");
      if (card) {
        delta = { dx: Math.round(dx / pitch), dy: Math.round(dy / row), resize };
        arrange(cards, delta).forEach((c, i) => {
          box(i, left + c.x * pitch, top + c.y * row, c.w * pitch - gapX, c.h * row - gapY,
            i ? "" : resize ? c.w + " × " + c.h : "列 " + (c.x + 1) + " · 行 " + (c.y + 1));
        });
      } else {
        const x0 = (startX - rect.left) / scale + Math.min(dx, 0);
        const y0 = (startY - rect.top) / scale + Math.min(dy, 0);
        const width = Math.abs(dx), height = Math.abs(dy);
        const nodes = Array.from(grid.querySelectorAll<HTMLElement>(":scope > [data-widget-id]"));
        hits = nodes.filter(node => {
          const yes = node.offsetLeft < x0 + width && node.offsetLeft + node.offsetWidth > x0 &&
            node.offsetTop < y0 + height && node.offsetTop + node.offsetHeight > y0;
          node.classList.toggle("st-candidate", yes);
          return yes;
        }).map(node => node.dataset.widgetId!);
        box(0, x0, y0, width, height, "");
      }
      const viewport = scroll.getBoundingClientRect();
      const step = y < viewport.top + 24 ? -12 : y > viewport.bottom - 24 ? 12 : 0;
      if (step) {
        const before = scroll.scrollTop;
        scroll.scrollTop += step;
        if (scroll.scrollTop !== before) frame = requestAnimationFrame(draw);
      }
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX; y = e.clientY;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function cleanup() {
      cancelAnimationFrame(frame);
      ghosts.forEach(el => el.remove());
      grid?.classList.remove("st-dragging");
      grid?.querySelectorAll(".st-candidate").forEach(el => el.classList.remove("st-candidate"));
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cleanup);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cleanup);
      cancel.current = undefined;
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX; y = e.clientY;
      cancelAnimationFrame(frame);
      draw();
      cleanup();
      if (!card) { select(hits); return; }
      if (dragged && (delta.dx || delta.dy)) commit(ids, delta);
      select(dragged ? ids : [card.id]);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
    cancel.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cleanup);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cleanup);
  };
}
