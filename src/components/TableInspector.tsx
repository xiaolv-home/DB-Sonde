import { usePanelSwitch } from "../hooks/usePanelSwitch";
import { GridSectionVisible } from "./GridWindowContext";
import DataPanel from "./TableDataPanel";
import { useWorkspaceReady } from "./WorkspaceOpening";
import { useTableMetadata, type TableSection as Section } from "./useTableMetadata";
import { useUnsavedChanges } from "../hooks/useUnsavedChanges";
import { useEffect, useRef, useState } from "react";
import { Braces, Columns3, Database, KeyRound, Loader2, RefreshCw, Sparkles, TableProperties } from "lucide-react";
import { useAi } from "../features/ai/aiStore";
import { rowKeyOf } from "../lib/tableEditing";
import { useApp, type TableTab } from "../store/appStore";
import { useStructureEditor } from "./StructureEditing";
import { ColumnsPanel, DdlPanel, formatBytes, IndexesPanel, preloadDdlCode, PropertiesPanel } from "./TableMetadataPanels";
import { useI18n } from "../hooks/useI18n";

export default function TableInspector({ tab }: { tab: TableTab }) {
  const { t } = useI18n();
  const kind = useApp((state) => state.meta[tab.connId]?.kind);
  const [section, setSection] = useState<Section>("data");
  const metadataRef = usePanelSwitch(section);
  const [reloadKey, setReloadKey] = useState(0);
  const lastRevision = useRef(tab.dataRevision);
  const [metadataReloadKey, setMetadataReloadKey] = useState(0);
  const { columns, columnsReady, indexes, info, ddl, loading, error, notice } =
    useTableMetadata(tab, section, reloadKey, metadataReloadKey);
  useWorkspaceReady(columnsReady && section !== "data");
  useEffect(() => {
    if (section === "ddl") void preloadDdlCode();
  }, [section]);

  const [hasUnsavedDataEdits, setHasUnsavedDataEdits] = useState(false);
  useUnsavedChanges(tab.id, hasUnsavedDataEdits);
  useEffect(() => {
    if (hasUnsavedDataEdits || lastRevision.current === tab.dataRevision) return;
    lastRevision.current = tab.dataRevision;
    setReloadKey(value => value + 1);
  }, [tab.dataRevision, hasUnsavedDataEdits]);

  // 双击改注释 / 数据类型;改成功后重新读一遍表结构(DDL、列、注释都跟着变)
  const structure = useStructureEditor(tab, info?.estimatedRows, () => setMetadataReloadKey((value) => value + 1));
  /* 没有主键也能改:按整行定位(见 rowKeyOf)。ClickHouse 没有逐行改删的语义,照旧只读。 */
  const rowKey = rowKeyOf(columns);
  const editable = tab.objectKind === "table" && kind !== "clickhouse" && rowKey.columns.length > 0;
  const editHint = tab.objectKind === "view"
    ? t("edit.viewReadOnly")
    : !editable
      ? t("edit.primaryKeyRequired")
      : rowKey.wholeRow ? t("edit.hintWholeRow") : t("edit.hint");

  const sections: { id: Section; label: string; icon: typeof TableProperties; count?: number }[] = [
    { id: "data", label: t("inspector.data"), icon: Database },
    { id: "columns", label: t("inspector.columns"), icon: Columns3, count: columnsReady ? columns.length : undefined },
    { id: "indexes", label: t("inspector.indexes"), icon: KeyRound, count: indexes?.length },
    { id: "properties", label: t("inspector.properties"), icon: TableProperties },
    { id: "ddl", label: "DDL", icon: Braces },
  ];

  const guardUnsavedDataEdits = (change: () => void) => {
    if (hasUnsavedDataEdits) {
      useApp.getState().showToast({ kind: "error", text: t("edit.saveBeforeDataChange") });
      return;
    }
    change();
  };

  const refresh = () => guardUnsavedDataEdits(() => { if (section === "data") setReloadKey(value => value + 1); else setMetadataReloadKey(value => value + 1); });

  const subtitle = [
    `${tab.database}${tab.schema && tab.schema !== "main" ? ` / ${tab.schema}` : ""}`,
    t(tab.objectKind === "view" ? "inspector.view" : "inspector.table"),
    info?.comment,
  ].filter(Boolean).join(" · ");

  return (
    <div className="object-workspace table-inspector">
      {/* 标题、分区标签、行数大小、操作压成一行,把高度让给数据。
          引擎 / 排序规则不常看,放进行数那块的提示和「属性」里。 */}
      <div className="ti-bar">
        <div className="table-title-icon">
          {tab.objectKind === "view" ? <Braces size={14} /> : <TableProperties size={14} />}
        </div>
        <div className="ti-bar-title" title={[tab.table, subtitle].join("\n")}>
          <strong>{tab.table}</strong>
          <span className="muted">{subtitle}</span>
        </div>

        <div className="ti-bar-tabs">
          {sections.map((item) => {
            const Icon = item.icon;
            const on = section === item.id;
            return (
              <button
                key={item.id}
                aria-pressed={on}
                aria-label={item.label}
                className={on ? "on" : ""}
                title={item.label}
                onClick={() => guardUnsavedDataEdits(() => setSection(item.id))}
              >
                <Icon size={13} />
                <span>{item.label}</span>
                {item.count != null && <b>{item.count}</b>}
              </button>
            );
          })}
        </div>
        <div className="toolbar-spacer" />
        {(info?.estimatedRows != null || info?.dataSize != null) && <span
          className="ti-bar-stats"
          title={[
            `${t("inspector.engine")}: ${info?.engine || "—"}`,
            `${t("inspector.rows")}: ${info?.estimatedRows?.toLocaleString() ?? "—"}`,
            `${t("inspector.dataSize")}: ${formatBytes(info?.dataSize)}`,
            `${t("inspector.collation")}: ${info?.collation || "—"}`,
          ].join("\n")}
        >
          {info?.estimatedRows != null && t("inspector.rowsShort", { count: info.estimatedRows.toLocaleString() })}
          {info?.estimatedRows != null && info?.dataSize != null && <i>·</i>}
          {info?.dataSize != null && formatBytes(info.dataSize)}
        </span>}
        <button
          className="btn ghost sm"
          title={t("inspector.askAi")}
          onClick={() =>
            useAi.getState().seedAsk(
              `解释一下 ${tab.table} 这张表:大致用途、关键字段的含义,并给出一个示例的只读查询。`,
            )
          }
        >
          <Sparkles size={13} /> <span className="ti-bar-ai-label">AI</span>
        </button>
        <button className="icon-btn" title={t("action.refresh")} onClick={refresh}>
          <RefreshCw size={15} />
        </button>
      </div>

      <section className="object-content">
        <div className="inspector-body" style={{ display: "flex", flexDirection: "column" }}>
          <div ref={metadataRef} style={{ display: section === "data" ? "none" : undefined }}>
            {loading ? (
              <div className="object-state"><Loader2 size={18} className="spin" /> {t("inspector.loadingMetadata")}</div>
            ) : error ? (
              <div className="object-state error">{error}</div>
            ) : (
              <>
                {notice && <div className="object-notice">{notice}</div>}
                {section === "properties" ? (
                  <PropertiesPanel tab={tab} info={info} onComment={structure.onTableComment} />
                ) : section === "columns" ? (
                  <ColumnsPanel columns={columns} onComment={structure.onColumnComment} onType={structure.onColumnType} />
                ) : section === "indexes" ? (
                  <IndexesPanel indexes={indexes ?? []} />
                ) : section === "ddl" ? (
                  <DdlPanel ddl={ddl} kind={kind} />
                ) : null}
              </>
            )}
          </div>
          <div style={{ display: section === "data" ? "flex" : "none", flex: 1, minHeight: 0, flexDirection: "column" }}>
            <GridSectionVisible.Provider value={section === "data"}>
              <DataPanel
                tab={tab}
                kind={kind}
                columns={columns}
                engine={info?.engine}
                columnsReady={columnsReady}
                editable={editable}
                editHint={editHint}
                reloadKey={reloadKey}
                onDirtyChange={setHasUnsavedDataEdits}
              />
            </GridSectionVisible.Provider>
          </div>
        </div>
      </section>
      {structure.dialog}
    </div>
  );
}
