import { createContext, useContext } from "react";

/** 限制后台页保留的网格节点数。编辑状态归各自的工作区管理。 */
const GridWindowEnabled = createContext(true);
export default GridWindowEnabled;

// 后台仍可保留最近几页的单元格。只有实际显示的网格可以读写滚动位置。
export const GridTabVisible = createContext(true);
export const GridSectionVisible = createContext(true);

export function useGridVisible() {
  const tab = useContext(GridTabVisible);
  const section = useContext(GridSectionVisible);
  return tab && section;
}
