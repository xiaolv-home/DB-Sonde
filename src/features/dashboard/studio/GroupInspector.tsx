import {
  AlignStartVertical, AlignEndVertical, AlignStartHorizontal, AlignEndHorizontal,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween, Columns3, Rows3, Copy, Eye, EyeOff,
  MoveHorizontal, MoveVertical, Trash2, X, Group,
} from "lucide-react";
import type { DashboardWidget } from "../domain";
import { arrange, type Arrange } from "./arrange";
import { TYPE_META } from "./catalog";

const tools: [Arrange, string, typeof Group][] = [
  ["left", "左对齐", AlignStartVertical], ["right", "右对齐", AlignEndVertical],
  ["top", "顶对齐", AlignStartHorizontal], ["bottom", "底对齐", AlignEndHorizontal],
  ["across", "水平等距", AlignHorizontalSpaceBetween], ["down", "垂直等距", AlignVerticalSpaceBetween],
  ["width", "统一宽度", MoveHorizontal], ["height", "统一高度", MoveVertical],
  ["row", "铺满一行", Columns3], ["column", "排成一列", Rows3],
];

export default function GroupInspector({ cards, onLayout, onSelect, onDuplicate, onDelete, onVisible }: {
  cards: DashboardWidget[];
  onLayout: (op: Arrange) => void;
  onSelect: (ids: string[]) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onVisible: (visible: boolean) => void;
}) {
  const visible = cards.some(c => !c.visible);
  return <>
    <div className="st-insp-head st-insp-heading"><Group size={15} />已选 {cards.length} 个组件
      <span className="toolbar-spacer" /><button className="icon-btn" title="取消选择 (Esc)" onClick={() => onSelect([])}><X size={14} /></button>
    </div>
    <div className="st-insp-body">
      <div className="st-group-tools">
        {tools.map(([op, label, Icon]) => {
          const valid = arrange(cards, op).length > 0;
          const hint = op === "row" ? "一行最多 6 个组件" : (op === "across" || op === "down") && cards.length < 3
            ? "请至少选择 3 个组件" : "空间不足，会造成组件重叠";
          return <button key={op} disabled={!valid} title={valid ? label : hint} onClick={() => onLayout(op)}><Icon size={15} />{label}</button>;
        })}
      </div>
      <p className="st-insp-hint">统一尺寸以首选组件为准。方向键微调位置，拖动标题可整体移动。</p>
      <div className="st-group-actions">
        <button className="btn sm" onClick={onDuplicate}><Copy size={13} />复制</button>
        <button className="btn sm" onClick={() => onVisible(visible)}>{visible ? <Eye size={13} /> : <EyeOff size={13} />}{visible ? "显示" : "隐藏"}</button>
        <button className="btn sm" onClick={onDelete}><Trash2 size={13} />删除</button>
      </div>
      {cards.map(c => {
        const Icon = TYPE_META[c.type].icon;
        return <div className="st-group-item" key={c.id}><Icon size={14} /><span>{c.title}</span><small>{c.w} × {c.h}</small>
          <button title="移出选区" className="icon-btn" onClick={() => onSelect(cards.filter(item => item !== c).map(item => item.id))}><X size={12} /></button>
        </div>;
      })}
    </div>
  </>;
}
