import { rectBounds, ROW_H, type Rect } from "./resultGridModel";

type Edge = { left: number; top: number; width: number; height: number };
type Box = { x0: number; x1: number; y0: number; y1: number };

/** 在每个矩形边界比较两侧的覆盖情况。相邻或重叠选区只保留外沿,空洞仍有自己的边界。
 *  只遍历选区端点,与实际行数、滚动位置和虚拟窗口无关。 */
function traceEdges(boxes: Box[], horizontal: boolean, edges: Edge[]) {
  const events = boxes.flatMap(({ x0, x1, y0, y1 }) => {
    const [start, end, from, to] = horizontal ? [y0, y1, x0, x1] : [x0, x1, y0, y1];
    return [{ at: start, from, to, delta: 1 }, { at: end, from, to, delta: -1 }];
  }).sort((a, b) => a.at - b.at);
  const stops = [...new Set(events.flatMap(e => [e.from, e.to]))].sort((a, b) => a - b);
  const index = new Map(stops.map((v, i) => [v, i]));
  const coverage = new Int32Array(stops.length);
  for (let i = 0; i < events.length;) {
    const at = events[i].at;
    const before = coverage.slice();
    while (i < events.length && events[i].at === at) {
      const { from, to, delta } = events[i++];
      for (let j = index.get(from)!; j < index.get(to)!; j++) coverage[j] += delta;
    }
    // 最后一个端点覆盖恒为 0,用于收尾。将右边和下边内收 1px,避免撑大滚动范围。
    let side = 0, start = 0;
    for (let j = 0; j < stops.length; j++) {
      const next = Number(coverage[j] > 0) - Number(before[j] > 0);
      if (next === side) continue;
      if (side) {
        const pos = side > 0 ? at : at - 1;
        const length = stops[j] - start;
        edges.push(horizontal
          ? { left: start, top: pos, width: length, height: 1 }
          : { left: pos, top: start, width: 1, height: length });
      }
      start = stops[j];
      side = next;
    }
  }
}

/** 坐标系与数据行相同。裁到真实数据范围,不可裁到屏幕边缘。 */
export function selectionEdges(ranges: Rect[], offsets: number[], gutter: number, rowCount: number, rowHeight = ROW_H): Edge[] {
  const boxes: Box[] = [];
  for (const range of ranges) {
    const { r0, r1, c0, c1 } = rectBounds(range);
    const left = Math.max(0, c0), right = Math.min(offsets.length - 1, c1 + 1);
    const top = Math.max(0, r0), bottom = Math.min(rowCount, r1 + 1);
    if (left >= right || top >= bottom) continue;
    boxes.push({
      x0: gutter + offsets[left], x1: gutter + offsets[right],
      y0: top * rowHeight, y1: bottom * rowHeight,
    });
  }
  const edges: Edge[] = [];
  if (boxes.length) {
    traceEdges(boxes, true, edges);
    traceEdges(boxes, false, edges);
  }
  return edges;
}
