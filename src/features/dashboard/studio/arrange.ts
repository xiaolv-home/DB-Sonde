import { maxOf, minOf } from "../../../lib/numbers";
import { overlaps, resolveGroupLayout, sameLayoutScope, type DashboardDocument, type DashboardWidget } from "../domain";

export type Arrange = "left" | "right" | "top" | "bottom" | "across" | "down" | "width" | "height" | "row" | "column" | "compact";
export type LayoutEdit = Arrange | { dx: number; dy: number; resize?: boolean };
const limit = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function selectionFor(widgets: DashboardWidget[], ids: string[], id: string, toggle: boolean) {
  const target = widgets.find(w => w.id === id);
  if (!target) return [];
  if (!toggle) return [id];
  const group = new Set(widgets.filter(w => sameLayoutScope(target, w)).map(w => w.id));
  const keep = ids.filter(key => group.has(key) && key !== id);
  return ids.includes(id) ? keep : [...keep, id];
}

export function selectedCards(widgets: DashboardWidget[], ids: string[]) {
  const byId = new Map(widgets.map(w => [w.id, w]));
  return ids.map(id => byId.get(id)).filter((w): w is DashboardWidget => Boolean(w));
}

/** Use the first selected card as size reference. Preserve relative offsets
 * when moving a group against the edges of the twelve-column grid. */
export function arrange(cards: DashboardWidget[], edit: LayoutEdit): DashboardWidget[] {
  if (!cards.length || !cards.every(c => sameLayoutScope(cards[0], c))) return [];
  const left = minOf(cards.map(c => c.x))!;
  const right = maxOf(cards.map(c => c.x + c.w))!;
  const top = minOf(cards.map(c => c.y))!;
  const bottom = maxOf(cards.map(c => c.y + c.h))!;
  if (typeof edit !== "string") {
    const dx = limit(edit.dx, -left, 12 - right), dy = Math.max(-top, edit.dy);
    return cards.map(c => edit.resize
      ? { ...c, w: limit(c.w + edit.dx, 2, 12 - c.x), h: limit(c.h + edit.dy, 2, 10) }
      : { ...c, x: c.x + dx, y: c.y + dy });
  }
  const order = [...cards].sort((a, b) => a.y - b.y || a.x - b.x);
  if (edit === "row" || edit === "column") {
    const count = cards.length;
    if (edit === "row" && count > 6) return [];
    let y = top;
    return order.map((card, index) => {
      if (edit === "row") {
        const x = Math.round(index * 12 / count);
        return { ...card, x, y: top, w: Math.round((index + 1) * 12 / count) - x };
      }
      const item = { ...card, x: left, w: right - left, y };
      y += item.h;
      return item;
    });
  }
  if (edit === "across" || edit === "down") {
    const axis = edit === "across" ? "x" : "y";
    const size = axis === "x" ? "w" : "h";
    const span = axis === "x" ? right - left : bottom - top;
    const free = span - cards.reduce((sum, c) => sum + c[size], 0);
    if (free < 0 || cards.length < 3) return [];
    let start = axis === "x" ? left : top;
    return order.sort((a, b) => a[axis] - b[axis]).map((card, index) => {
      const pos = start + Math.round(index * free / (cards.length - 1));
      start += card[size];
      return { ...card, [axis]: pos };
    });
  }
  const result: DashboardWidget[] = [];
  for (const c of order) {
    const next = { ...c };
    if (edit === "left") next.x = left;
    if (edit === "right") next.x = right - c.w;
    if (edit === "top") next.y = top;
    if (edit === "bottom") next.y = bottom - c.h;
    if (edit === "width") { next.w = cards[0].w; next.x = Math.min(next.x, 12 - next.w); }
    if (edit === "height") next.h = cards[0].h;
    if (edit === "compact") {
      next.y = 0;
      for (const prev of result) {
        if (prev.x < c.x + c.w && c.x < prev.x + prev.w) next.y = Math.max(next.y, prev.y + prev.h);
      }
    }
    result.push(next);
  }
  // Reject impossible alignments instead of stacking cards over one another.
  return result.some((a, i) => result.some((b, j) => j < i && overlaps(a, b))) ? [] : result;
}

export function applyLayout(doc: DashboardDocument, ids: string[], edit: LayoutEdit) {
  const cards = selectedCards(doc.widgets, ids);
  const edits = arrange(cards, edit);
  if (!edits.length) return doc;
  const before = new Map(cards.map(w => [w.id, w]));
  if (edits.every(({ id, x, y, w, h }) => {
    const old = before.get(id)!;
    return old.x === x && old.y === y && old.w === w && old.h === h;
  })) return doc;
  return { ...doc, widgets: resolveGroupLayout(edits, doc.widgets) };
}
