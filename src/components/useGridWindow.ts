import { useContext, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import GridWindowEnabled, { useGridVisible } from "./GridWindowContext";
import { EMPTY_WINDOW, gridWindow, windowIndices, type GridWindow } from "./gridWindow";
import { ROW_H, type Pos } from "./resultGridModel";

function sameRange(a: GridWindow, b: GridWindow) {
  return a.rowStart === b.rowStart && a.rowEnd === b.rowEnd && a.colStart === b.colStart && a.colEnd === b.colEnd;
}

const NO_COLUMNS = [0];

/** 原生表格和结果网格共用观察器。原生表格只截取行,没有列偏移量。 */
export function useViewportRange(
  container: RefObject<HTMLDivElement | null>, rowCount: number, rowHeight: number, offsets = NO_COLUMNS,
) {
  const enabled = useContext(GridWindowEnabled);
  const visible = useGridVisible();
  const [range, setRange] = useState(EMPTY_WINDOW);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el || !enabled || !visible) return;
    const read = () => {
      const { clientWidth, clientHeight } = el;
      // display:none 时浏览器报告 0。保留最后的范围,切回时首帧即可显示原来的单元格。
      if (!clientWidth || !clientHeight) return;
      return gridWindow(el.scrollTop, el.scrollLeft, clientHeight, clientWidth, rowCount, rowHeight, offsets);
    };
    const initial = read();
    let current = initial;
    if (initial) setRange(previous => sameRange(previous, initial) ? previous : initial);
    const sync = () => {
      const next = read();
      if (!next || (current && sameRange(current, next))) return;
      current = next;
      // 原生滚动事件和 ResizeObserver 均在绘制前到达。大跨度跳转不再等下一帧补内容。
      flushSync(() => setRange(next));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    el.addEventListener("scroll", sync, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", sync);
    };
  }, [container, rowCount, rowHeight, offsets, enabled, visible]);

  return enabled ? range : EMPTY_WINDOW;
}

export function useGridWindow(
  container: RefObject<HTMLDivElement | null>, rowCount: number, offsets: number[], editing: Pos | null, rowHeight = ROW_H,
) {
  const { rowStart, rowEnd, colStart, colEnd } = useViewportRange(container, rowCount, rowHeight, offsets);
  const rows = useMemo(() => windowIndices(rowStart, rowEnd, rowCount, editing?.r),
    [rowStart, rowEnd, rowCount, editing?.r]);
  const columns = useMemo(() => {
    let previousEnd = 0;
    return windowIndices(colStart, colEnd, offsets.length - 1, editing?.c).map(index => {
      const style = { marginLeft: offsets[index] - previousEnd, width: offsets[index + 1] - offsets[index] };
      previousEnd = offsets[index + 1];
      return { index, style };
    });
  }, [colStart, colEnd, offsets, editing?.c]);
  return { rows, columns };
}
