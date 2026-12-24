import { serializeResult } from "../../lib/export";
import { usePreferences } from "../../store/preferences";
import type { QueryResult } from "../../types";
import type { Category } from "./catalog";

// Only synthetic values. The example uses the same escaping path as a real CSV file.
const example: QueryResult = {
  columns: [{ name: "item", typeName: "text" }, { name: "price", typeName: "decimal" }],
  rows: [["Coffee", 12.5], ["Tea, milk", 15]], elapsedMs: 0, truncated: false,
};

function CsvPreview() {
  const csv = usePreferences(p => serializeResult(example, "csv", p));
  return <div className="pref-preview">
    <div><span>CSV</span><samp className="pref-csv">{csv}</samp></div>
  </div>;
}

export function SettingPreview({ category, zh }: { category: Category; zh: boolean }) {
  if (category === "export") return <CsvPreview />;
  if (category === "python") return <div className="pref-preview">
    <div><span>Python</span><code className="pref-python">print(sum([4, 8]))</code></div>
    <div><span>{zh ? "输出" : "Output"}</span><samp className="pref-output">12</samp></div>
  </div>;
  if (category !== "appearance" && category !== "sql") return null;
  return <div className="pref-preview" aria-label={zh ? "字号预览" : "Font preview"}>
    <div><span>{zh ? "界面" : "Interface"}</span><b>{zh ? "查询结果" : "Query results"}</b></div>
    <div><span>{zh ? "数据" : "Data"}</span><samp>2026-12-17　1,024.50</samp></div>
    <div><span>SQL</span><code><b>SELECT</b> <em>price</em> <b>FROM</b> orders</code></div>
  </div>;
}
