import { useCallback, useEffect, useRef, useState } from "react";

/** 只有停留在同一元素时才量位置并显示提示。扫过一排表头不触发布局或重绘。 */
export function useHoverHint<T>(delay = 220) {
  const [hint, setHint] = useState<T | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setHint(null);
  }, []);
  const schedule = (target: HTMLElement, describe: (box: DOMRect) => T) => {
    hide();
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (!target.isConnected) return;
      const box = target.getBoundingClientRect();
      if (box.width && box.height) setHint(describe(box));
    }, delay);
  };
  useEffect(() => {
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, [hide]);
  return { hint, schedule, hide };
}
