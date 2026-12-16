import { useCallback, useEffect, useRef, useState } from "react";

/** 指针事件比屏幕刷新勤得多(触控板能到 120Hz 以上),每次都重排一遍是白干:
 *  一帧只处理最新的那次。`flush` 在松手时用,保证停在最后的位置上。 */
export function perFrame<A extends unknown[]>(fn: (...args: A) => void) {
  let latest: A | null = null;
  let frame = 0;
  const run = () => {
    frame = 0;
    if (latest) { const args = latest; latest = null; fn(...args); }
  };
  const call = (...args: A) => {
    latest = args;
    if (!frame) frame = requestAnimationFrame(run);
  };
  call.flush = () => {
    run(); // 还挂着的那一帧到时发现没有新值,什么也不做
  };
  return call;
}

/** 拖动期间全局锁光标、禁选中、关过渡(规则在 motion.css)。返回收尾函数。 */
export function lockDragCursor(cursor: string) {
  const { classList, style } = document.body;
  classList.add("is-dragging");
  style.setProperty("--drag-cursor", cursor);
  return () => {
    classList.remove("is-dragging");
    style.removeProperty("--drag-cursor");
  };
}

/** 只跟随启动拖动的指针。松开、失焦、系统取消和组件卸载共用同一条清理路径。 */
export function usePointerDrag() {
  const finish = useRef<(() => void) | null>(null);
  useEffect(() => () => finish.current?.(), []);
  return useCallback((e: React.PointerEvent<HTMLElement>, {
    move, end, cursor,
  }: {
    move: (event: PointerEvent) => void;
    end?: () => void;
    cursor?: string;
  }) => {
    if (finish.current) return;
    const unlock = cursor ? lockDragCursor(cursor) : undefined;
    const { currentTarget, pointerId } = e;
    const apply = perFrame(move);
    const onMove = (event: PointerEvent) => {
      if (event.pointerId === pointerId) apply(event);
    };
    const release = (event: PointerEvent) => {
      if (event.pointerId === pointerId) stop();
    };
    const stop = () => {
      if (finish.current !== stop) return;
      finish.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", stop);
      currentTarget.removeEventListener("lostpointercapture", release);
      if (currentTarget.isConnected && currentTarget.hasPointerCapture(pointerId)) currentTarget.releasePointerCapture(pointerId);
      unlock?.();
      apply.flush();
      end?.();
    };
    finish.current = stop;
    try { currentTarget.setPointerCapture(pointerId); } catch { /* 指针可能已释放,仍由 window 监听结束事件。 */ }
    currentTarget.addEventListener("lostpointercapture", release);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", stop);
  }, []);
}

/**
 * 分隔条拖动。
 *
 * 按下时 `start()` 读一次**当前**尺寸,之后每次移动都用「起点尺寸 + 从按下到现在的总位移」
 * 算新尺寸,交给 `move(startValue, delta)`。
 *
 * 以前是每次移动只给「这一下挪了几像素」,由调用方拿渲染时的高度去减 ——
 * 可回调在按下那一刻就定死了,里面的高度一直是按下时的值,于是每次都是
 * 「起点 − 最近几像素」,结果区只在原地抖,拖不动。现在起点和总位移都由这里管,
 * 调用方拿不到过期的值。
 */
export function useDrag(
  axis: "x" | "y",
  { start, move }: { start: () => number; move: (startValue: number, delta: number) => void },
) {
  const [active, setActive] = useState(false);
  const drag = usePointerDrag();

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const origin = axis === "x" ? e.clientX : e.clientY;
      const startValue = start();
      drag(e, {
        move: ev => move(startValue, (axis === "x" ? ev.clientX : ev.clientY) - origin),
        end: () => setActive(false),
        cursor: axis === "x" ? "col-resize" : "row-resize",
      });
      setActive(true);
    },
    [axis, start, move, drag],
  );

  return { active, onPointerDown };
}

/**
 * 浮在容器角上的小条(比如结果区右下角的求和条)拖到别处,免得挡住数据。
 * 位置按「离容器右边、下边多远」存,本机记住(localStorage 读写失败就用默认);双击把手回到默认。
 * 渲染时用 CSS min() 夹在容器里,容器变小了也不会跑出去。
 */
export function useFloatingCorner(storageKey: string, defaults: { right: number; bottom: number }) {
  const drag = usePointerDrag();
  const [pos, setPos] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.bottom)) return saved as typeof defaults;
    } catch { /* 读不到就用默认 */ }
    return defaults;
  });
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const panel = e.currentTarget.parentElement;
    const box = panel?.offsetParent?.getBoundingClientRect();
    if (!panel || !box) return;
    const { width, height } = panel.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, ...pos };
    let latest = pos;
    const clamp = (v: number, max: number) => Math.max(4, Math.min(v, max));
    const onMove = (ev: PointerEvent) => {
      latest = {
        right: clamp(start.right - (ev.clientX - start.x), box.width - width - 4),
        bottom: clamp(start.bottom - (ev.clientY - start.y), box.height - height - 4),
      };
      setPos(latest);
    };
    drag(e, {
      move: onMove,
      end: () => {
        try { localStorage.setItem(storageKey, JSON.stringify(latest)); } catch { /* 记不住就算了 */ }
      },
    });
  }, [pos, storageKey, drag]);
  const reset = useCallback(() => {
    setPos(defaults);
    try { localStorage.removeItem(storageKey); } catch { /* 无所谓 */ }
  }, [defaults, storageKey]);
  const style = { right: `min(${pos.right}px, calc(100% - 120px))`, bottom: `min(${pos.bottom}px, calc(100% - 40px))` };
  return { style, handleProps: { onPointerDown, onDoubleClick: reset } };
}
