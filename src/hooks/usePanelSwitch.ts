import { prefersReducedMotion } from "../lib/motion";
import { useLayoutEffect, useRef, type RefObject } from "react";

/** Soften a deliberate tab change without remounting the panel, its scroll
 * position or any editors. Updating the current view's data has no effect. */
export function usePanelSwitch(view: string, viewport?: RefObject<HTMLDivElement | null>) {
  const local = useRef<HTMLDivElement>(null);
  const ref = viewport ?? local;
  const last = useRef(view);

  useLayoutEffect(() => {
    if (last.current === view) return;
    last.current = view;
    const node = ref.current;
    if (!node?.animate || prefersReducedMotion() ||
        document.body.classList.contains("is-dragging") || !node.getClientRects().length) return;

    const fade = node.animate([{ opacity: .78 }, { opacity: 1 }], { duration: 120, easing: "ease-out" });
    return () => fade.cancel();
  }, [view, ref]);

  return ref;
}
