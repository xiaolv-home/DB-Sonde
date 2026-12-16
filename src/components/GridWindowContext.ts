import { createContext } from "react";

/** 限制后台页保留的网格节点数。编辑状态归各自的工作区管理。 */
const GridWindowEnabled = createContext(true);
export default GridWindowEnabled;
