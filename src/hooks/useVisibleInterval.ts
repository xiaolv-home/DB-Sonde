import { useEffect } from "react";

/** 只在页面可见时更新。恢复时若已错过周期,补一次即可。传入稳定的回调,避免无关渲染重置周期。 */
export function useVisibleInterval(callback: () => void, delay: number | null) {
  useEffect(() => {
    if (delay == null || delay <= 0) return;
    let timer: number | undefined;
    let last = performance.now();
    const tick = () => {
      last = performance.now();
      callback();
    };
    const sync = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      timer = window.setInterval(tick, delay);
      if (performance.now() - last >= delay) tick();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [callback, delay]);
}
