import { Boxes, ChevronDown, Plus, Settings2 } from "lucide-react";
import { MenuItem, PopButton } from "../../../components/StudioKit";
import { openAsset } from "../../assets/AssetShell";
import { useDatasets } from "../../datasets/datasetsStore";
import type { DashboardWidget } from "../domain";

/** 右侧数据页和可选的字段浏览器共用同一套切换逻辑。 */
export default function DatasetPicker({ datasetId, widget, onDataset, onChange }: {
  datasetId?: string;
  widget?: DashboardWidget;
  onDataset: (id: string) => void;
  onChange?: (widget: DashboardWidget) => void;
}) {
  const datasets = useDatasets((s) => s.datasets);
  const loaded = useDatasets((s) => s.loaded);
  const dataset = datasets.find((d) => d.id === datasetId);
  const choose = (id: string, close: () => void) => {
    close();
    if (widget && onChange) {
      if (id === widget.datasetId) return;
      // 换数据集:旧字段多半对不上了,留着只会查出一句报错
      const names = new Set(datasets.find((d) => d.id === id)?.fields.map((f) => f.name) ?? []);
      const keep = (n?: string) => (n && names.has(n) ? n : undefined);
      const dims = (widget.bindings.dimensions ?? []).filter((d) => names.has(d));
      onChange({
        ...widget,
        datasetId: id,
        bindings: {
          ...widget.bindings,
          dimensions: dims, dimension: dims[0],
          seriesDimension: keep(widget.bindings.seriesDimension),
          measures: (widget.bindings.measures ?? []).filter((m) => names.has(m)),
          conditions: (widget.bindings.conditions ?? []).filter((c) => names.has(c.field)),
        },
      });
    }
    onDataset(id);
  };

  return (
    <PopButton className={`st-ds-pick ${dataset ? "" : "empty"}`} width={260} title="选择数据集"
      label={<><Boxes size={14} /><span>{dataset?.name || (loaded ? "选择数据集" : "正在读取…")}</span><ChevronDown size={13} /></>}>
      {(close) => (
        <>
          <div className="st-menu-scroll">
            {datasets.map((d) => (
              <MenuItem key={d.id} on={d.id === dataset?.id} icon={<Boxes size={13} />}
                hint={`${d.fields.filter((f) => !f.hidden).length} 列`} onClick={() => choose(d.id, close)}>{d.name || "未命名数据集"}</MenuItem>
            ))}
            {datasets.length === 0 && <p className="st-empty">还没有数据集</p>}
          </div>
          <div className="st-pm-sep" />
          <MenuItem icon={<Plus size={13} />} onClick={() => { close(); useDatasets.getState().edit("new"); }}>新建数据集</MenuItem>
          <MenuItem icon={<Settings2 size={13} />} onClick={() => { close(); openAsset("datasets"); }}>管理全部数据集</MenuItem>
        </>
      )}
    </PopButton>
  );
}
