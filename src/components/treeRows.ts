import type { TreeNode } from "../store/appTypes";

export const TREE_ROW_HEIGHT = 28;

interface Row {
  node: TreeNode;
  depth: number;
  parentKey?: string;
  hidden: boolean;
}

/** 保留手动顺序与实际父节点。隐藏整个分支时不遍历其子节点。 */
export function treeRows(roots: string[], nodes: Record<string, TreeNode>, hiddenKeys: string[], showHidden: boolean) {
  const hidden = new Set(hiddenKeys);
  const rows: Row[] = [];
  function visit(keys: string[], depth: number, parentKey?: string) {
    for (const key of keys) {
      const node = nodes[key];
      if (!node) continue;
      const isHidden = hidden.has(key);
      if (isHidden && !showHidden) continue;
      rows.push({ node, depth, parentKey, hidden: isHidden });
      if (node.expanded) visit(node.childKeys, depth + 1, key);
    }
  }
  visit(roots, 0);
  return rows;
}
