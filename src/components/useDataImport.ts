import { useI18n } from "../hooks/useI18n";
import { supportsAtomicWrites } from "../lib/tableWrite";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  buildCreateTableDdl,
  buildImportSqlBatch,
  inferColumnMappings,
  IMPORT_MAX_FILE_BYTES,
  parseImportFile,
  sanitizeIdentifier,
  type ImportColumnMapping,
  type ParsedTabularSheet,
} from "../lib/tabularImport";
import { dbKey, schemaKey } from "../store/stateKeys";
import { useApp } from "../store/appStore";
import type { ColumnInfo, TableInfo } from "../types";
import { useConfirm } from "./useConfirm";

export interface ImportProps {
  connId: string;
  database: string;
  schema?: string;
  initialTable?: string;
  onClose: () => void;
  onWrite?: (table: string, completed: boolean) => void;
}

export function useDataImport({ connId, database, schema = "", initialTable, onClose, onWrite }: ImportProps, onDismiss = onClose) {
  const { t } = useI18n();
  const connection = useApp(s => s.meta[connId]);
  const kind = connection?.kind;
  const connName = useApp((s) => s.connections.find((c) => c.id === connId)?.name ?? connId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileVersion = useRef(0);
  const namedFile = useRef(0);
  const importingRef = useRef(false);
  const { askConfirm, confirmDialog } = useConfirm();

  const [fileName, setFileName] = useState("");
  const [rawBuffer, setRawBuffer] = useState<Uint8Array | null>(null);
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(true);
  const [sheets, setSheets] = useState<ParsedTabularSheet[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);

  const [mode, setMode] = useState<"create" | "append">(initialTable ? "append" : "create");
  const [targetTable, setTargetTable] = useState(initialTable ?? "");
  const [truncateBeforeAppend, setTruncateBeforeAppend] = useState(false);

  const [existingTables, setExistingTables] = useState<TableInfo[]>([]);
  const targetKey = JSON.stringify([connId, database, schema, targetTable]);
  const [targetColumns, setTargetColumns] = useState<{
    key: string; connection: typeof connection; columns: ColumnInfo[];
  } | null>(null);
  const existingCols = targetColumns?.key === targetKey && targetColumns.connection === connection ? targetColumns.columns : null;
  const [mappings, setMappings] = useState<ImportColumnMapping[]>([]);
  const [showDdlPreview, setShowDdlPreview] = useState(false);

  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !importingRef.current) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  useEffect(() => {
    let alive = true;
    setExistingTables([]);
    api
      .listTables(connId, database, schema)
      .then((list) => {
        if (!alive) return;
        const onlyTables = list.filter((t) => t.kind === "table");
        setExistingTables(onlyTables);
      })
      .catch(() => { if (alive) setError(t("import.guard.list")); });
    return () => {
      alive = false;
    };
  }, [connId, database, schema, connection, t]);

  useEffect(() => {
    setTargetColumns(null);
    if (mode !== "append" || !targetTable || !connection) return;
    let alive = true;
    api
      .listColumns(connId, database, schema, targetTable)
      .then((cols) => {
        if (alive) setTargetColumns({ key: targetKey, connection, columns: cols });
      })
      .catch(() => {
        if (alive) setError(t("import.guard.loadColumns"));
      });
    return () => {
      alive = false;
    };
  }, [connId, database, schema, mode, targetTable, targetKey, connection, t]);

  useEffect(() => {
    if (!rawBuffer || !fileName) return;
    let alive = true;
    setParsing(true);
    setError(null);
    parseImportFile(fileName, rawBuffer, firstRowIsHeader)
      .then((parsed) => {
        if (!alive) return;
        setSheets(parsed);
        const safeIdx = Math.min(sheetIdx, Math.max(0, parsed.length - 1));
        setSheetIdx(safeIdx);
        if (namedFile.current !== fileVersion.current && mode === "create") {
          setTargetTable(sanitizeIdentifier(parsed[safeIdx]?.name ?? fileName.replace(/\.[^.]+$/, ""), "imported_table"));
        }
        namedFile.current = fileVersion.current;
      })
      .catch((e) => {
        if (alive) {
          setSheets([]);
          setError(String(e));
        }
      })
      .finally(() => {
        if (alive) setParsing(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawBuffer, fileName, firstRowIsHeader]);

  const activeSheet = sheets[sheetIdx] ?? null;

  // Replacement is an explicit choice for one source and one destination.
  useEffect(() => {
    setTruncateBeforeAppend(false);
  }, [activeSheet, mode, targetKey, connection]);

  useEffect(() => {
    setMappings(activeSheet && (mode === "create" || existingCols?.length)
      ? inferColumnMappings(activeSheet, kind, mode === "append" ? existingCols ?? undefined : undefined)
      : []);
  }, [activeSheet, mode, kind, existingCols]);

  const handleFile = async (file: File) => {
    if (importingRef.current) return;
    const version = ++fileVersion.current;
    setError(null);
    setSheets([]);
    setMappings([]);
    setRawBuffer(null);
    setFileName(file.name);
    setSheetIdx(0);
    setParsing(true);
    try {
      if (file.size > IMPORT_MAX_FILE_BYTES) throw new Error(t("import.guard.size"));
      const buf = new Uint8Array(await file.arrayBuffer());
      if (version === fileVersion.current) setRawBuffer(buf);
    } catch (e) {
      if (version !== fileVersion.current) return;
      setError(t("import.guard.readError", { reason: String(e) }));
      setParsing(false);
    }
  };

  const ddlPreview = useMemo(() => {
    if (mode !== "create" || !targetTable.trim() || mappings.length === 0) return "";
    try {
      return buildCreateTableDdl(kind, database, schema, targetTable, mappings);
    } catch (e) {
      return `-- ${String(e)}`;
    }
  }, [mode, kind, database, schema, targetTable, mappings]);

  const updateMapping = (idx: number, patch: Partial<ImportColumnMapping>) => {
    setMappings((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  const target = existingTables.find(table => table.name === targetTable);
  const engine = target?.engine?.toLowerCase();
  const replaceAllowed = supportsAtomicWrites(kind, connection?.manualTransactions, engine);
  const atomic = mode === "append" ? replaceAllowed : kind === "postgres" || kind === "sqlite";
  const replacing = replaceAllowed && truncateBeforeAppend && mode === "append";
  const canImport = !!connection && !!activeSheet && !parsing && !importing &&
    (mode === "create" || (!!target && !!existingCols?.length && activeSheet.rows.length > 0)) && mappings.some(m => m.enabled);

  const runImport = async () => {
    if (!canImport || !activeSheet || importingRef.current) return;
    setError(null);
    const cleanTable = mode === "create" ? targetTable.trim() : targetTable;
    if (!cleanTable.trim()) {
      setError(t("import.guard.tableName"));
      return;
    }
    if (mode === "create" && existingTables.some((t) => t.name.toLowerCase() === cleanTable.toLowerCase())) {
      setError(t("import.guard.duplicate", { table: cleanTable }));
      return;
    }
    if (mode === "append" && mappings.some(m => m.enabled && !existingCols?.some(col => col.name === m.targetName))) {
      setError(t("import.guard.selectColumns"));
      return;
    }
    importingRef.current = true;
    setImporting(true);
    try {
      const statements = buildImportSqlBatch({
        kind,
        database,
        schema,
        table: cleanTable,
        mode,
        truncateBeforeAppend: replacing,
        mappings,
        rows: activeSheet.rows,
      });
      if (!atomic && statements.length > 1 && !await askConfirm(t("edit.nonAtomic"), t("import.title"))) return;
      if (replacing && !(await askConfirm(
        t("import.guard.confirm", { table: cleanTable }),
        t("import.guard.clearTitle"),
        t("import.guard.clearAction"),
      ))) return;
      if (useApp.getState().meta[connId] !== connection) throw new Error(t("import.guard.changed"));
      try {
        await api.runStatements(connId, database, statements);
      } catch (error) {
        if (!atomic) onWrite?.(cleanTable, false);
        throw error;
      }
      onWrite?.(cleanTable, true);
      const treeTargetKey = schema && schema !== "main" ? schemaKey(connId, database, schema) : dbKey(connId, database);
      void useApp.getState().refreshNode(treeTargetKey, { silent: true });
      void useApp.getState().loadCatalog(connId, database, true);
      useApp.getState().showToast({
        kind: "success",
        text: useApp.getState().autocommit[connId] === false ? t("edit.manualPending") : t("import.guard.success", { count: activeSheet.rows.length.toLocaleString(), table: cleanTable }),
      });
      useApp.getState().openTableInspector({
        key: `${treeTargetKey}/t:${cleanTable}`,
        kind: "table",
        label: cleanTable,
        connId,
        database,
        schema,
        table: cleanTable,
        childKeys: [],
        hasChildren: true,
        loaded: false,
        loading: false,
        expanded: false,
      }, { refresh: true });
      onClose();
    } catch (e) {
      setError(t("import.guard.failed", { reason: String(e) }));
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  return {
    t, confirmDialog, connName, fileInputRef, importingRef, fileName, firstRowIsHeader,
    setFirstRowIsHeader, sheets, sheetIdx, setSheetIdx, mode, setMode, targetTable,
    setTargetTable, truncateBeforeAppend, setTruncateBeforeAppend, existingTables, existingCols,
    mappings, showDdlPreview, setShowDdlPreview, parsing, importing, dragActive, setDragActive,
    error, activeSheet, handleFile, ddlPreview, updateMapping, replaceAllowed, atomic,
    canImport, runImport,
  };
}
