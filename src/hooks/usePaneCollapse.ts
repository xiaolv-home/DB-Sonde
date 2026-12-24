import { prefersReducedMotion } from "../lib/motion";
import { useLayoutEffect, useRef } from "react";

/** Animate only an explicit fold/unfold. Normal resizing, initial layout and
 * restored tabs use their final size immediately. The toolbar can wrap. */
export function usePaneCollapse(collapsed: boolean, height: number) {
  const pane = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const previous = useRef(collapsed);
  const active = useRef<Animation | null>(null);

  useLayoutEffect(() => () => { active.current?.cancel(); }, []);
  useLayoutEffect(() => {
    const node = pane.current;
    const changed = previous.current !== collapsed;
    previous.current = collapsed;
    if (!node || !bar.current) return;

    // A second click reverses from the displayed height, not the old endpoint.
    const current = active.current ? node.offsetHeight : undefined;
    active.current?.cancel();
    active.current = null;
    delete node.dataset.folding;
    if (!changed || !node.animate || document.body.classList.contains("is-dragging") ||
        prefersReducedMotion() || !node.offsetHeight) return;

    const folded = bar.current.offsetHeight + node.offsetHeight - node.clientHeight;
    const from = current ?? (collapsed ? height : folded);
    const to = collapsed ? folded : height;
    if (from === to) return;

    node.dataset.folding = "";
    const animation = node.animate(
      [{ flexBasis: from + "px" }, { flexBasis: to + "px" }],
      { duration: 160, easing: "cubic-bezier(.22,.65,.32,1)", fill: "forwards" },
    );
    active.current = animation;
    animation.onfinish = () => {
      if (active.current !== animation) return;
      active.current = null;
      delete node.dataset.folding;
      animation.cancel();
    };
  }, [collapsed, height]);

  return { pane, bar };
}
