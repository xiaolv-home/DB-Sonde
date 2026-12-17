import { useMemo, useState, type RefObject } from "react";
import { useApp } from "../../../store/appStore";
import { duplicateWidget } from "../dashboardService";
import { sameLayoutScope, type DashboardDocument, type DashboardWidget } from "../domain";
import { applyLayout, selectedCards, selectionFor, type LayoutEdit } from "./arrange";

export function useCanvasSelection(
  widgets: DashboardWidget[] | undefined,
  update: (fn: (current: DashboardDocument) => DashboardDocument) => void,
  root: RefObject<HTMLDivElement | null>,
) {
  const [ids, setIds] = useState<string[]>([]);
  const cards = useMemo(() => selectedCards(widgets ?? [], ids), [widgets, ids]);
  const selection = useMemo(() => cards.map(c => c.id), [cards]);

  const select = (id?: string, toggle = false) => {
    setIds(current => id ? selectionFor(widgets ?? [], current, id, toggle) : []);
  };
  const reveal = (id: string) => requestAnimationFrame(() => {
    const node = root.current?.querySelector<HTMLElement>('[data-widget-id="' + CSS.escape(id) + '"]');
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    root.current?.focus({ preventScroll: true });
  });
  const locate = (id: string) => { select(id); reveal(id); };
  const all = () => setIds((widgets ?? [])
    .filter(w => cards[0] ? sameLayoutScope(cards[0], w) : !w.parentId).map(w => w.id));
  const layout = (keys: string[], op: LayoutEdit) => {
    let changed = false;
    update(current => {
      const next = applyLayout(current, keys, op);
      changed = next !== current;
      return next;
    });
    if (!changed && typeof op === "string") {
      useApp.getState().showToast({ kind: "info", text: "已是当前布局" });
    }
  };
  const remove = (keys = selection) => {
    const deleted = new Set(keys);
    update(doc => ({ ...doc, widgets: doc.widgets.filter(w => !deleted.has(w.id) && !(w.parentId && deleted.has(w.parentId))) }));
    setIds(current => current.filter(id => !deleted.has(id)));
  };
  const duplicate = () => {
    if (!cards.length) return;
    const copies: string[] = [];
    update(doc => {
      let next = doc;
      for (const card of cards) {
        const copy = duplicateWidget(next, card.id, card.title + " 副本");
        next = copy.doc;
        copies.push(copy.id);
      }
      return next;
    });
    setIds(copies);
    reveal(copies[0]);
  };
  const visibility = (visible: boolean) => {
    const group = new Set(selection);
    update(doc => ({ ...doc, widgets: doc.widgets.map(w => group.has(w.id) ? { ...w, visible } : w) }));
  };

  return { selectedWidget: cards.length === 1 ? cards[0] : undefined, selection, cards, setIds, select,
    all, layout, locate, reveal, remove, duplicate, visibility };
}
