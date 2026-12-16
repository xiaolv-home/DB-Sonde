import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import type { TableColumnSpec } from "../pivot";

export interface VisibleColumn {
  index: number;
  column?: TableColumnSpec;
  width: number;
  left?: number;
}

interface Props {
  columns: VisibleColumn[];
  depth: number;
  viewport: { left: number; width: number };
  frozen: boolean;
  sort: { key: string; dir: "asc" | "desc" } | null;
  onSort: (c: TableColumnSpec) => void;
}

function sameGroup(a: TableColumnSpec, b: TableColumnSpec | undefined, level: number) {
  if (!a.groups || !b?.groups) return false;
  for (let i = 0; i <= level; i++) if (a.groups[i] !== b.groups[i]) return false;
  return true;
}

/** 整个 thead 一起固定。跨行的维度和右侧总计仅出现在首行，每层都保留虚拟列的占位。 */
export default function DashboardTableHeader({ columns, depth, viewport, frozen, sort, onSort }: Props) {
  // 宽分组的标题居中于露出来的部分，否则年份可能完全在屏幕外或被左侧冻结列挡住。
  const x = [0];
  let start = viewport.left;
  for (const { width, left } of columns) {
    x.push(x[x.length - 1] + width);
    if (left != null) start += width;
  }
  const right = viewport.width ? viewport.left + viewport.width : Infinity;
  return (
    <thead className={frozen ? "freeze-header" : undefined}>
      {Array.from({ length: depth + 1 }, (_, level) => {
        const cells: ReactNode[] = [];
        for (let i = 0; i < columns.length; i++) {
          const { index, column, left } = columns[i];
          if (!column) {
            cells.push(<th key={index} className="dash-dt-pad" aria-hidden />);
          } else if (column.groups?.length && level < depth) {
            let end = i + 1;
            while (end < columns.length && sameGroup(column, columns[end].column, level)) end++;
            const from = Math.max(x[i], start);
            const width = Math.max(0, Math.min(right, x[end]) - from);
            cells.push(
              <th key={index} scope="colgroup" colSpan={end - i} className="grouphead">
                <span style={{ marginLeft: from - x[i], width }}>{column.groups[level]}</span>
              </th>,
            );
            i = end - 1;
          } else if (level === 0 || column.groups?.length) {
            const active = sort?.key === column.key;
            cells.push(
              <th key={index} data-column={index} scope="col" rowSpan={level ? 1 : depth + 1}
                className={`${column.kind === "metric" ? "num" : ""} ${left != null ? "frozen" : ""}`}
                style={{ left }} onClick={() => onSort(column)}
                aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                <span className="dash-dt-th">{column.label}</span>
                {active && (sort.dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
              </th>,
            );
          }
        }
        return <tr key={level}>{cells}</tr>;
      })}
    </thead>
  );
}
