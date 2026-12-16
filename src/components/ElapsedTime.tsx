import { useReducer, useState } from "react";
import { useVisibleInterval } from "../hooks/useVisibleInterval";
import { useApp } from "../store/appStore";

interface Props {
  tabId: string;
  startedAt?: number;
  interval: number;
}

/** 和数据库任务分开计时,切回标签时依据起点还原真实耗时。 */
export default function ElapsedTime({ tabId, startedAt, interval }: Props) {
  const active = useApp(s => s.activeTabId === tabId);
  const [mountedAt] = useState(Date.now);
  const [, tick] = useReducer(n => n + 1, 0);
  useVisibleInterval(tick, active ? interval : null);
  return (Math.max(0, Date.now() - (startedAt ?? mountedAt)) / 1000).toFixed(1);
}
