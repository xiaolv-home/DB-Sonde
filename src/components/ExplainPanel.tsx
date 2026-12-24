import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Code2, Gauge, Loader2, Sparkles } from "lucide-react";
import { useAi } from "../features/ai/aiStore";
import { useI18n } from "../hooks/useI18n";
import { api } from "../lib/api";
import { buildExplainAiPrompt, type ExplainSeverity, type ParsedExplainPlan } from "../lib/explainPlan";
import { maxOf } from "../lib/numbers";
import { useApp } from "../store/appStore";
import type { DbKind } from "../types";
import ResultGrid from "./ResultGrid";

interface Props {
  connId: string;
  database?: string;
  kind?: DbKind;
  plan?: ParsedExplainPlan;
  loading?: boolean;
  error?: string;
}

function toneColors(tone: ExplainSeverity): { bg: string; fg: string; border: string } {
  switch (tone) {
    case "danger":
      return {
        bg: "color-mix(in srgb, var(--red) 14%, var(--surface-2))",
        fg: "var(--red)",
        border: "color-mix(in srgb, var(--red) 35%, var(--border))",
      };
    case "warn":
      return {
        bg: "color-mix(in srgb, var(--amber) 14%, var(--surface-2))",
        fg: "var(--amber)",
        border: "color-mix(in srgb, var(--amber) 35%, var(--border))",
      };
    case "ok":
      return {
        bg: "color-mix(in srgb, var(--green) 14%, var(--surface-2))",
        fg: "var(--green)",
        border: "color-mix(in srgb, var(--green) 35%, var(--border))",
      };
  }
}

export default function ExplainPanel({ connId, database, kind, plan, loading, error }: Props) {
  const { t } = useI18n();
  const [showRaw, setShowRaw] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);

  const maxStepRows = useMemo(() => {
    if (!plan) return 0;
    const nums = plan.steps
      .map((s) => s.estimatedRows)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    return maxOf(nums) ?? 0;
  }, [plan]);

  if (loading) {
    return (
      <div className="result-placeholder" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
        <Loader2 size={16} className="spin" /> {t("query.explainRunning")}
      </div>
    );
  }

  if (error) {
    return <div className="result-error">{error}</div>;
  }

  if (!plan) {
    return <div className="result-placeholder">点击上方工具栏「执行计划」分析当前查询</div>;
  }

  const diagnoseWithAi = async () => {
    if (loadingAi) return;
    setLoadingAi(true);
    try {
      const targets = plan.referencedTables.slice(0, 6);
      const settled = await Promise.all(
        targets.map(async (ref) => {
          const db = ref.database || database || "";
          const schema = ref.schema || "";
          try {
            const [columns, indexes] = await Promise.all([
              api.listColumns(connId, db, schema, ref.table),
              api.listIndexes(connId, db, schema, ref.table),
            ]);
            return { table: ref.table, database: db || undefined, columns, indexes };
          } catch {
            return null;
          }
        }),
      );
      const tableMetadata = settled.filter((x): x is NonNullable<typeof x> => x !== null);
      const prompt = buildExplainAiPrompt({ sql: plan.sql, kind, plan, tableMetadata });
      useAi.getState().seedAsk(prompt);
    } catch (e) {
      useApp.getState().showToast({ kind: "error", text: String(e) });
    } finally {
      setLoadingAi(false);
    }
  };

  const summaryTone = toneColors(plan.summarySeverity);

  return (
    <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "8px 12px",
          borderBottom: "1px solid var(--border)",
          background: summaryTone.bg,
          flexWrap: "wrap",
          fontSize: "var(--fs-12-5)",
        }}
      >
        {plan.summarySeverity === "ok" ? (
          <CheckCircle2 size={15} style={{ color: summaryTone.fg, flex: "0 0 auto" }} />
        ) : (
          <AlertTriangle size={15} style={{ color: summaryTone.fg, flex: "0 0 auto" }} />
        )}
        <strong style={{ color: summaryTone.fg }}>
          {plan.fullTableScans > 0
            ? `发现 ${plan.fullTableScans} 处全表扫描`
            : plan.filesorts > 0 || plan.tempTables > 0
              ? "未见全表扫描，存在额外排序/临时表开销"
              : "执行计划良好（未发现全表扫描）"}
        </strong>
        {plan.filesorts > 0 && <span className="muted">· 文件排序 {plan.filesorts} 处</span>}
        {plan.tempTables > 0 && <span className="muted">· 临时表 {plan.tempTables} 处</span>}
        {plan.totalEstimatedRows > 0 && (
          <span className="muted">· 预估扫描 {plan.totalEstimatedRows.toLocaleString()} 行</span>
        )}
        <span className="muted">· {plan.elapsedMs} ms</span>

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <button className="btn sm ghost" onClick={() => setShowRaw((v) => !v)}>
            <Code2 size={13} /> {showRaw ? "可视化视图" : "原始输出"}
          </button>
          <button className="btn sm primary" disabled={loadingAi} onClick={() => void diagnoseWithAi()}>
            {loadingAi ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
            {t("query.explainAi")}
          </button>
        </div>
      </div>

      {showRaw ? (
        <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
          <ResultGrid result={plan.rawResult} editable={false} />
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 10 }}>
          <table className="object-grid" style={{ margin: 0 }}>
            <thead>
              <tr>
                <th>算子 / 步骤</th>
                <th>访问对象</th>
                <th>风险与访问诊断</th>
                <th>命中索引</th>
                <th style={{ textAlign: "right" }}>预估扫描行数</th>
                <th>附加信息 (Filter / Extra)</th>
              </tr>
            </thead>
            <tbody>
              {plan.steps.map((step) => {
                const pct =
                  maxStepRows > 0 && step.estimatedRows != null && step.estimatedRows > 0
                    ? Math.min(100, Math.max(4, Math.round((step.estimatedRows / maxStepRows) * 100)))
                    : 0;
                return (
                  <tr key={step.id}>
                    <td className="mono" style={{ paddingLeft: 10 + step.depth * 18, whiteSpace: "nowrap" }}>
                      <Gauge size={12} style={{ verticalAlign: "-1px", marginRight: 6, color: "var(--text-3)" }} />
                      {step.operation}
                    </td>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {step.objectName || "—"}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        {step.badges.length > 0 ? (
                          step.badges.map((b, idx) => {
                            const c = toneColors(b.tone);
                            return (
                              <span
                                key={idx}
                                style={{
                                  display: "inline-block",
                                  padding: "1px 7px",
                                  borderRadius: 999,
                                  fontSize: "var(--fs-11-5)",
                                  fontWeight: 600,
                                  background: c.bg,
                                  color: c.fg,
                                  border: `1px solid ${c.border}`,
                                }}
                              >
                                {b.label}
                              </span>
                            );
                          })
                        ) : (
                          <span className="muted">{step.accessType || "—"}</span>
                        )}
                      </div>
                    </td>
                    <td className="mono">
                      {step.chosenIndex ? (
                        <span style={{ color: "var(--green)", fontWeight: 600 }}>{step.chosenIndex}</span>
                      ) : step.possibleIndexes ? (
                        <span style={{ color: "var(--amber)" }} title={`候选索引：${step.possibleIndexes}`}>
                          未命中 (候选: {step.possibleIndexes})
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="numeric mono" style={{ minWidth: 130 }}>
                      {step.estimatedRows != null ? (
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3 }}>
                          <span>
                            {step.estimatedRows.toLocaleString()}
                            {step.filteredPct != null ? ` (${step.filteredPct}%)` : ""}
                          </span>
                          {pct > 0 && (
                            <div style={{ width: 90, height: 4, borderRadius: 2, background: "var(--surface-3)", overflow: "hidden" }}>
                              <div
                                style={{
                                  width: `${pct}%`,
                                  height: "100%",
                                  background: step.severity === "danger" ? "var(--red)" : step.severity === "warn" ? "var(--amber)" : "var(--accent)",
                                }}
                              />
                            </div>
                          )}
                        </div>
                      ) : step.cost != null ? (
                        <span>cost {step.cost.toFixed(1)}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="mono muted" style={{ fontSize: "var(--fs-11-5)", maxWidth: 340, wordBreak: "break-word" }}>
                      {step.detail || "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
