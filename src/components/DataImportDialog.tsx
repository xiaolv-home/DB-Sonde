import { useDismissTransition } from "../hooks/useDismissTransition";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload, X } from "lucide-react";
import { inferLogicalFromDbType, sanitizeIdentifier } from "../lib/tabularImport";

import { useDataImport, type ImportProps } from "./useDataImport";

export default function DataImportDialog(props: ImportProps) {
  const { database, schema = "", onClose } = props;
  const { ref, closing, dismiss } = useDismissTransition(onClose);
  const {
    t, confirmDialog, connName, fileInputRef, importingRef, fileName, firstRowIsHeader,
    setFirstRowIsHeader, sheets, sheetIdx, setSheetIdx, mode, setMode, targetTable,
    setTargetTable, truncateBeforeAppend, setTruncateBeforeAppend, existingTables, existingCols,
    mappings, showDdlPreview, setShowDdlPreview, parsing, importing, dragActive, setDragActive,
    error, activeSheet, handleFile, ddlPreview, updateMapping, replaceAllowed, atomic,
    canImport, runImport,
  } = useDataImport(props, dismiss);
  return (
    <div ref={ref} inert={closing} className="modal-backdrop" onMouseDown={(e) => !importingRef.current && e.target === e.currentTarget && dismiss()}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="导入 CSV / Excel 数据"
        style={{
          width: "min(920px, 94vw)",
          maxWidth: 920,
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head" style={{ gap: 10 }}>
          <FileSpreadsheet size={17} style={{ color: "var(--accent)" }} />
          <h3>导入 CSV / Excel 数据</h3>
          <span className="muted" style={{ fontSize: "var(--fs-12)" }}>
            {connName} · {database}
            {schema && schema !== "main" ? `.${schema}` : ""}
          </span>
          <button
            className="icon-btn"
            style={{ marginLeft: "auto" }}
            disabled={importing}
            onClick={dismiss}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" inert={importing} style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 14 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,.txt,.xlsx"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = "";
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: `1.5px dashed ${dragActive ? "var(--accent)" : "var(--border-2)"}`,
              borderRadius: 10,
              padding: activeSheet ? "12px 16px" : "28px 20px",
              background: dragActive ? "var(--accent-soft)" : "var(--surface-2)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: activeSheet ? "space-between" : "center",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {parsing ? <Loader2 size={18} className="spin" /> : <Upload size={18} style={{ color: "var(--accent)" }} />}
              <div>
                <div style={{ fontWeight: 600, fontSize: "var(--fs-13)" }}>
                  {fileName ? fileName : "拖入 .csv / .tsv / .xlsx 文件，或点击选择本地文件"}
                </div>
                <div className="muted" style={{ fontSize: "var(--fs-11-5)", marginTop: 2 }}>
                  {activeSheet
                    ? `共识别 ${activeSheet.headers.length} 列 · ${activeSheet.rows.length.toLocaleString()} 行数据（自动兼容 UTF-8 / GB18030 编码）`
                    : t("import.formats")}
                </div>
              </div>
            </div>
            {activeSheet && <span className="btn sm">重新选择文件</span>}
          </div>

          {activeSheet && (
            <>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
                <div>
                  <label style={{ display: "block", fontSize: "var(--fs-12)", color: "var(--text-2)", marginBottom: 4 }}>导入方式</label>
                  <div className="kind-tabs">
                    <button
                      type="button"
                      className={mode === "create" ? "on" : ""}
                      onClick={() => {
                        setMode("create");
                        if (!targetTable || existingTables.some((t) => t.name === targetTable)) {
                          setTargetTable(sanitizeIdentifier(activeSheet.name, "imported_table"));
                        }
                      }}
                    >
                      新建表并导入
                    </button>
                    <button
                      type="button"
                      className={mode === "append" ? "on" : ""}
                      disabled={existingTables.length === 0}
                      onClick={() => {
                        setMode("append");
                        if (!existingTables.some((t) => t.name === targetTable)) {
                          setTargetTable(existingTables[0]?.name ?? "");
                        }
                      }}
                    >
                      导入到已有表
                    </button>
                  </div>
                </div>

                {sheets.length > 1 && (
                  <div>
                    <label style={{ display: "block", fontSize: "var(--fs-12)", color: "var(--text-2)", marginBottom: 4 }}>Excel 工作表</label>
                    <select
                      className="select"
                      value={sheetIdx}
                      onChange={(e) => {
                        const nextIdx = Number(e.target.value);
                        setSheetIdx(nextIdx);
                        if (mode === "create") {
                          setTargetTable(sanitizeIdentifier(sheets[nextIdx]?.name ?? "imported_table", "imported_table"));
                        }
                      }}
                    >
                      {sheets.map((s, idx) => (
                        <option key={s.name} value={idx}>
                          {s.name} ({s.rows.length} 行)
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div style={{ flex: "1 1 200px" }}>
                  <label style={{ display: "block", fontSize: "var(--fs-12)", color: "var(--text-2)", marginBottom: 4 }}>
                    {mode === "create" ? "新建表名" : "目标已有表"}
                  </label>
                  {mode === "create" ? (
                    <input
                      className="input mono"
                      value={targetTable}
                      onChange={(e) => setTargetTable(e.target.value)}
                      placeholder="例如 dim_store_mapping"
                    />
                  ) : (
                    <select className="select mono" value={targetTable} onChange={(e) => setTargetTable(e.target.value)}>
                      {existingTables.map((t) => (
                        <option key={t.name} value={t.name}>
                          {t.name}
                          {t.comment ? ` — ${t.comment}` : ""}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--fs-12-5)", height: 32, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={firstRowIsHeader}
                    onChange={(e) => setFirstRowIsHeader(e.target.checked)}
                  />
                  首行作为列名
                </label>

                {mode === "append" && replaceAllowed && (
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--fs-12-5)", height: 32, cursor: "pointer", color: truncateBeforeAppend ? "var(--red)" : undefined }}>
                    <input
                      type="checkbox"
                      checked={truncateBeforeAppend}
                      onChange={(e) => setTruncateBeforeAppend(e.target.checked)}
                    />
                    导入前清空原表
                  </label>
                )}
              </div>

              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                  <b style={{ fontSize: "var(--fs-12-5)" }}>字段映射与类型推断（已选 {mappings.filter((m) => m.enabled).length} / {mappings.length} 列）</b>
                  {mode === "create" && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => setShowDdlPreview((v) => !v)}
                    >
                      {showDdlPreview ? "收起建表 SQL" : "预览建表 DDL"}
                    </button>
                  )}
                </div>

                {mode === "create" && showDdlPreview && (
                  <pre className="confirm-text" style={{ marginBottom: 10, maxHeight: 150, overflow: "auto" }}>
                    {ddlPreview}
                  </pre>
                )}

                <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid var(--border)", borderRadius: 8 }}>
                  <table className="object-grid" style={{ margin: 0 }}>
                    <thead>
                      <tr>
                        <th style={{ width: 42 }}>导入</th>
                        <th>源文件列</th>
                        <th>目标表列名</th>
                        <th>数据类型</th>
                        {mode === "create" && <th style={{ width: 70 }}>允许空</th>}
                        <th>首行样例值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mappings.map((col, idx) => (
                        <tr key={col.sourceIndex} style={{ opacity: col.enabled ? 1 : 0.5 }}>
                          <td>
                            <input
                              type="checkbox"
                              checked={col.enabled}
                              disabled={mode === "append" && !col.targetName}
                              onChange={(e) => updateMapping(idx, { enabled: e.target.checked })}
                            />
                          </td>
                          <td className="mono" style={{ whiteSpace: "pre-wrap" }}>{col.sourceHeader}</td>
                          <td>
                            {mode === "create" ? (
                              <input
                                className="input mono"
                                style={{ height: 26, padding: "0 6px", fontSize: "var(--fs-12)" }}
                                value={col.targetName}
                                onChange={(e) => updateMapping(idx, { targetName: e.target.value })}
                              />
                            ) : (
                              <select
                                className="select mono"
                                style={{ height: 26, padding: "0 6px", fontSize: "var(--fs-12)" }}
                                value={col.targetName}
                                onChange={(e) => {
                                  const picked = existingCols?.find((c) => c.name === e.target.value);
                                  updateMapping(idx, {
                                    targetName: e.target.value,
                                    sqlType: picked?.dataType ?? col.sqlType,
                                    nullable: picked?.nullable ?? col.nullable,
                                    logicalKind: inferLogicalFromDbType(picked?.dataType ?? col.sqlType, col.logicalKind),
                                    enabled: true,
                                  });
                                }}
                              >
                                {!col.targetName && <option disabled value="">{t("import.chooseColumn")}</option>}
                                {existingCols?.map((ec) => (
                                  <option key={ec.name} value={ec.name}>
                                    {ec.name} ({ec.dataType})
                                  </option>
                                ))}
                              </select>
                            )}
                          </td>
                          <td>
                            {mode === "create" ? (
                              <input
                                className="input mono"
                                style={{ height: 26, padding: "0 6px", fontSize: "var(--fs-12)", width: 140 }}
                                value={col.sqlType}
                                onChange={(e) => updateMapping(idx, { sqlType: e.target.value })}
                              />
                            ) : (
                              <span className="mono muted">{col.sqlType}</span>
                            )}
                          </td>
                          {mode === "create" && (
                            <td>
                              <input
                                type="checkbox"
                                checked={col.nullable}
                                onChange={(e) => updateMapping(idx, { nullable: e.target.checked })}
                              />
                            </td>
                          )}
                          <td className="mono muted" style={{ maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {activeSheet.rows[0]?.[col.sourceIndex] || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {activeSheet.rows.length > 0 && (
                <div>
                  <b style={{ fontSize: "var(--fs-12-5)", display: "block", marginBottom: 6 }}>
                    数据预览（前 {Math.min(8, activeSheet.rows.length)} 行 / 共 {activeSheet.rows.length.toLocaleString()} 行）
                  </b>
                  <div style={{ maxHeight: 160, overflow: "auto", border: "1px solid var(--border)", borderRadius: 8 }}>
                    <table className="object-grid" style={{ margin: 0 }}>
                      <thead>
                        <tr>
                          <th style={{ width: 40 }}>#</th>
                          {mappings.filter((m) => m.enabled).map((m) => (
                            <th key={m.sourceIndex} className="mono">{m.targetName}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeSheet.rows.slice(0, 8).map((row, rIdx) => (
                          <tr key={rIdx}>
                            <td className="numeric">{rIdx + 1}</td>
                            {mappings.filter((m) => m.enabled).map((m) => (
                              <td
                                key={m.sourceIndex}
                                className="mono"
                                style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                              >
                                {row[m.sourceIndex] ?? ""}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {error && (
            <div
              role="alert"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "9px 12px",
                borderRadius: 8,
                background: "color-mix(in srgb, var(--red) 10%, var(--surface-2))",
                color: "var(--red)",
                fontSize: "var(--fs-12-5)",
                whiteSpace: "pre-wrap",
              }}
            >
              <AlertTriangle size={15} style={{ flex: "0 0 auto", marginTop: 2 }} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <span className="muted" style={{ marginRight: "auto", fontSize: "var(--fs-12)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <CheckCircle2 size={14} style={{ color: "var(--green)" }} />
            {atomic ? t("import.atomic") : t("import.partial")}
          </span>
          <button className="btn" disabled={importing} onClick={dismiss}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={!canImport}
            onClick={() => void runImport()}
          >
            {importing ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
            {importing
              ? "正在导入…"
              : activeSheet
                ? `确认导入 (${activeSheet.rows.length.toLocaleString()} 行)`
                : "确认导入"}
          </button>
        </div>
        {confirmDialog}
      </div>
    </div>
  );
}
