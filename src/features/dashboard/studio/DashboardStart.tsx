import { useState } from "react";
import { ArrowUpRight, FileUp } from "lucide-react";
import type { Dataset } from "../../datasets/domain";
import type { DashboardWidget, DashboardWidgetType } from "../domain";
import { ALL_KINDS } from "./catalog";
import DatasetPicker from "./DatasetPicker";
import { starters, createStarter, labelOf, starterFields, type Starter } from "./starters";

function Miniature({ kind }: { kind: Starter }) {
  const table = (y: number, n: number) => Array.from({ length: n }, (_, i) =>
    <g key={i} transform={"translate(9 " + (y + i * 9) + ")"}>
      <path d="M0 0h35m12 0h23m14 0h24m15 0h23" fill="none" stroke="currentColor" strokeWidth="3" opacity={i ? 0.35 : 0.85} />
    </g>);
  return <svg viewBox="0 0 164 82" className="st-miniature" aria-hidden="true">
    {kind === "summary" ? <>
      {[5,58,111].map(x => <g key={x} transform={"translate(" + x + " 4)"}>
        <rect width="48" height="22" rx="2" fill="currentColor" opacity=".12" />
        <path d="M6 7h22M6 15h13" strokeWidth="3" stroke="currentColor" />
      </g>)}
      <path d="M6 65L23 52L36 57L50 41L65 49L77 43L87 48L105 33V76H6Z" fill="currentColor" opacity=".11"/>
      <path d="M6 65L23 52L36 57L50 41L65 49L77 43L87 48L105 33" stroke="currentColor" fill="none" strokeWidth="2"/>
      <path d="M116 37h43m-43 11h34m-34 11h29m-29 11h20" stroke="currentColor" strokeWidth="5" opacity=".62"/>
    </> : kind === "compare" ? <>
      {[12,25,18,33,21,28,14,24].map((h,i) => <rect key={i} x={9+i*12} y={40-h} width={8} height={h} rx="1" fill="currentColor" opacity={i===3?1:.5}/>)}
      <circle cx="135" cy="23" r="15" stroke="currentColor" fill="none" strokeWidth="8" opacity=".22" />
      <circle cx="135" cy="23" r="15" stroke="currentColor" fill="none" strokeWidth="8" strokeDasharray="55 45" />
      {table(54,3)}
    </> : table(10,8)}
  </svg>;
}

export default function DashboardStart({ datasets, activeId, onDataset, onAdd, onImport, onCreate }: {
  datasets: Dataset[]; activeId?: string; onDataset: (id: string) => void;
  onAdd: (type: DashboardWidgetType) => void; onImport: () => void; onCreate: (cards: DashboardWidget[]) => void;
}) {
  const [measure, setMeasure] = useState("");
  const [dimension, setDimension] = useState("");
  const dataset = datasets.find(d => d.id === activeId);
  const { measures, dims, category, date } = starterFields(dataset);
  return <section className="st-start">
    <header><h2>新建看板</h2><button className="btn sm" onClick={onImport}><FileUp size={14} />导入已有看板</button></header>
    <div className="st-start-fields">
      <label>数据集<DatasetPicker datasetId={activeId} onDataset={id => { onDataset(id); setMeasure(""); setDimension(""); }} /></label>
      {measures.length > 0 && <label>主要数值<select value={measure || measures[0].name} onChange={e => setMeasure(e.target.value)}>
        {measures.map(f => <option key={f.name} value={f.name}>{labelOf(f)}</option>)}
      </select></label>}
      {category && <label>分类维度<select value={dimension || category.name} onChange={e => setDimension(e.target.value)}>
        {dims.map(f => <option key={f.name} value={f.name}>{labelOf(f)}</option>)}
      </select></label>}
    </div>
    <div className="st-start-layouts">
      {starters.map(item => <button key={item.id} onClick={() => onCreate(createStarter(item.id, dataset, measure, dimension))}>
        <Miniature kind={item.id} />
        <strong>{item.label}<ArrowUpRight size={14} /></strong>
        <span>{item.id === "summary" && dataset && !date ? "核心指标、对比与排名" : item.hint}</span>
      </button>)}
    </div>
    <p>{!dataset ? "可以先选布局，再逐个绑定数据。" : !measures.length || !dims.length
      ? "缺少维度或数值的组件可在右侧补充字段。" : "按所选字段生成，可分别调整每个组件。"}</p>
    <div className="st-start-quick"><span>从单个组件开始</span>
      {ALL_KINDS.filter(item => item.quick).map(({ type, icon: Icon, label }) => {
        return <button key={type} className="btn sm" onClick={() => onAdd(type)}><Icon size={14} />{label}</button>;
      })}
    </div>
  </section>;
}
