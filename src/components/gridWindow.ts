/** 固定行高、可调列宽的表格。窗口范围均为左闭右开,像素坐标不含固定表头和行号。 */
export interface GridWindow {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

export const EMPTY_WINDOW: GridWindow = { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 0 };

export function columnOffsets(count: number, widthOf: (column: number) => number) {
  const offsets = [0];
  for (let i = 0; i < count; i++) offsets.push(offsets[i] + widthOf(i));
  return offsets;
}

function columnAt(offsets: number[], x: number) {
  let lo = 0, hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// 分块移动预绘区。小幅滚动只移动原生滚动容器,跨过边界再补一块。
export function gridWindow(
  top: number, left: number, height: number, width: number,
  rowCount: number, rowHeight: number, offsets: number[],
): GridWindow {
  // macOS 弹性滚动可能暂时越界。
  left = Math.max(0, left);
  top = Math.max(0, Math.min(top, rowCount * rowHeight));
  const first = Math.floor(top / rowHeight);
  const last = Math.ceil((top + height) / rowHeight);
  const rowBlock = 6;
  const colBlock = 2;
  return {
    rowStart: Math.max(0, Math.floor(first / rowBlock) - 1) * rowBlock,
    rowEnd: Math.min(rowCount, (Math.ceil(last / rowBlock) + 1) * rowBlock),
    colStart: Math.max(0, Math.floor(columnAt(offsets, left) / colBlock) - 1) * colBlock,
    colEnd: Math.min(offsets.length - 1, (Math.ceil((columnAt(offsets, left + width) + 1) / colBlock) + 1) * colBlock),
  };
}

/** 输入框即使临时滚出视口也要保持挂载。只额外保留该索引,不把中间的数据全部展开。 */
export function windowIndices(start: number, end: number, count: number, pinned?: number) {
  const items: number[] = [];
  const keep = pinned != null && pinned >= 0 && pinned < count;
  if (keep && pinned < start) items.push(pinned);
  for (let i = start; i < end && i < count; i++) items.push(i);
  if (keep && pinned >= end && pinned >= start) items.push(pinned);
  return items;
}
