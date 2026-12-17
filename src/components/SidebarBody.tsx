import { usePanelSwitch } from "../hooks/usePanelSwitch";
import { useLayoutEffect, useMemo, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useApp, type TreeNode } from "../store/appStore";
import TreeRow from "./TreeRow";
import { TREE_ROW_HEIGHT, treeRows } from "./treeRows";
import { useViewportRange } from "./useGridWindow";

export type Section = "conn" | "editor" | "files";

interface Props {
  viewport: RefObject<HTMLDivElement | null>;
  positions: RefObject<Record<Section, number>>;
  section: Section;
  showTree: boolean;
  onContext: (node: TreeNode, e: React.MouseEvent) => void;
  children: ReactNode;
}

const rowStyle = { "--tree-row-height": TREE_ROW_HEIGHT + "px" } as CSSProperties;

export default function SidebarBody({ viewport, positions, section, showTree, onContext, children }: Props) {
  usePanelSwitch(section, viewport);
  const roots = useApp(s => showTree ? s.rootKeys : null);
  const nodes = useApp(s => showTree ? s.nodes : null);
  const hidden = useApp(s => s.hiddenKeys);
  const showHidden = useApp(s => s.showHidden);
  const rows = useMemo(() => roots && nodes ? treeRows(roots, nodes, hidden, showHidden) : [],
    [roots, nodes, hidden, showHidden]);

  // 先恢复各栏滚动位置,再读取视口。固定内容高度,避免替换可见行时 WebKit 暂时缩短滚动范围。
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = positions.current[section];
  }, [section, positions, viewport]);
  const { rowStart, rowEnd } = useViewportRange(viewport, rows.length, TREE_ROW_HEIGHT);
  const start = Math.min(rowStart, rows.length);
  const end = Math.min(rowEnd, rows.length);
  return <div className="side-body" ref={viewport}>
    {showTree ? <div className="tree" style={rowStyle}>
      <div style={{ height: rows.length * TREE_ROW_HEIGHT, position: "relative" }}>
        <div style={{ position: "absolute", top: start * TREE_ROW_HEIGHT, left: 0, right: 0 }}>
          {rows.slice(start, end).map(row => <TreeRow key={row.node.key} {...row} onContext={onContext} />)}
        </div>
      </div>
    </div> : children}
  </div>;
}
