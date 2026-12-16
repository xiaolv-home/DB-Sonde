/* Dialect-aware EXPLAIN statement builder, structured plan parser, bottleneck detector
 * (Full Table Scan / Seq Scan / Filesort / Temp Table), and AI diagnostic prompt builder.
 */
import type { ColumnInfo, DbKind, IndexInfo, QueryResult } from "../types";
import { splitSqlStatements, stripLeadingComments } from "./sql";
import { extractReferencedTables } from "./sqlLineage";

export type ExplainSeverity = "ok" | "warn" | "danger";

export interface ExplainBadge {
  label: string;
  tone: ExplainSeverity;
}

export interface ExplainStep {
  id: string;
  depth: number;
  operation: string;
  objectName?: string;
  accessType?: string;
  chosenIndex?: string;
  possibleIndexes?: string;
  estimatedRows?: number | null;
  filteredPct?: number | null;
  cost?: number | null;
  severity: ExplainSeverity;
  badges: ExplainBadge[];
  detail?: string;
}

export interface ParsedExplainPlan {
  sql: string;
  elapsedMs: number;
  steps: ExplainStep[];
  fullTableScans: number;
  filesorts: number;
  tempTables: number;
  totalEstimatedRows: number;
  summarySeverity: ExplainSeverity;
  referencedTables: { database?: string; schema?: string; table: string }[];
  rawResult: QueryResult;
}

const WRITE_KEYWORD =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|MERGE|GRANT|REVOKE|CALL|EXEC|EXECUTE|VACUUM|ATTACH|DETACH)\b/i;

/** Validate & extract the single SELECT/WITH query to run EXPLAIN against. */
export function resolveExplainTargetSql(
  fullSql: string,
  selectedSql: string | undefined,
  kind?: DbKind,
): { ok: true; sql: string } | { ok: false; reason: string } {
  const candidate = selectedSql?.trim() || fullSql.trim();
  if (!candidate) return { ok: false, reason: "请先输入或选中一条 SELECT 查询语句" };

  const statements = splitSqlStatements(candidate, kind);
  if (statements.length === 0) return { ok: false, reason: "没有可分析的 SQL 语句" };
  if (statements.length > 1) {
    return { ok: false, reason: "当前有多个语句，请先框选要分析的那一条 SELECT 查询" };
  }

  let single = statements[0].trim().replace(/;+\s*$/, "");
  const body = stripLeadingComments(single);
  // If user already prefixed EXPLAIN (without ANALYZE), strip EXPLAIN so we generate canonical format.
  const explainPrefix = /^EXPLAIN(?:\s+QUERY\s+PLAN|\s*\([^)]*\))?\s+/i.exec(body);
  if (explainPrefix) {
    single = body.slice(explainPrefix[0].length).trim();
  }
  const cleanHead = stripLeadingComments(single);
  if (!/^(SELECT|WITH)\b/i.test(cleanHead)) {
    return { ok: false, reason: "执行计划仅支持分析 SELECT / WITH 只读查询语句" };
  }
  // Conservative safety guard: never allow write keywords inside CTEs or subqueries when running Explain.
  const strippedStrings = cleanHead.replace(/'(?:''|\\.|[^'])*'/g, "''").replace(/"(?:""|[^"])*"/g, '""');
  if (WRITE_KEYWORD.test(strippedStrings)) {
    return { ok: false, reason: "检测到写操作关键字，为保护数据安全已拦截执行计划分析" };
  }
  return { ok: true, sql: single };
}

let explainSequence = 0;

export function buildExplainSql(targetSql: string, kind?: DbKind): { statements: string[]; cleanupSql?: string } {
  switch (kind) {
    case "postgres":
      return { statements: [`EXPLAIN (FORMAT JSON) ${targetSql}`] };
    case "sqlite":
      return { statements: [`EXPLAIN QUERY PLAN ${targetSql}`] };
    case "clickhouse":
      return { statements: [`EXPLAIN indexes = 1 ${targetSql}`] };
    case "oracle": {
      const stmtId = `SONDE_${(Date.now().toString(36) + (explainSequence++).toString(36).padStart(6, "0")).toUpperCase()}`;
      return {
        statements: [
          `EXPLAIN PLAN SET STATEMENT_ID = '${stmtId}' FOR ${targetSql}`,
          `SELECT PLAN_TABLE_OUTPUT FROM TABLE(DBMS_XPLAN.DISPLAY(NULL, '${stmtId}', 'BASIC +PREDICATE +COST'))`,
        ],
        cleanupSql: `DELETE FROM PLAN_TABLE WHERE STATEMENT_ID = '${stmtId}'`,
      };
    }
    default:
      return { statements: [`EXPLAIN ${targetSql}`] };
  }
}

function colIndexMap(result: QueryResult): Map<string, number> {
  const m = new Map<string, number>();
  result.columns.forEach((c, idx) => m.set(c.name.toLowerCase(), idx));
  return m;
}

function cellStr(row: unknown[], idx: number | undefined): string {
  if (idx === undefined) return "";
  const v = row[idx];
  return v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
}

function cellNum(row: unknown[], idx: number | undefined): number | null {
  if (idx === undefined) return null;
  const v = row[idx];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseMysqlExplain(result: QueryResult): Omit<ParsedExplainPlan, "sql" | "elapsedMs" | "referencedTables" | "rawResult"> {
  const cols = colIndexMap(result);
  const steps: ExplainStep[] = [];
  let fullTableScans = 0;
  let filesorts = 0;
  let tempTables = 0;
  let totalEstimatedRows = 0;

  result.rows.forEach((row, idx) => {
    const selectType = cellStr(row, cols.get("select_type")) || "SIMPLE";
    const table = cellStr(row, cols.get("table"));
    const accessType = cellStr(row, cols.get("type"));
    const key = cellStr(row, cols.get("key"));
    const possibleKeys = cellStr(row, cols.get("possible_keys"));
    const rows = cellNum(row, cols.get("rows"));
    const filtered = cellNum(row, cols.get("filtered"));
    const extra = cellStr(row, cols.get("extra"));

    const badges: ExplainBadge[] = [];
    let severity: ExplainSeverity = "ok";

    const upperType = accessType.toUpperCase();
    if (upperType === "ALL") {
      fullTableScans++;
      severity = "danger";
      badges.push({ label: "ALL 全表扫描", tone: "danger" });
    } else if (upperType === "INDEX") {
      severity = "warn";
      badges.push({ label: "index 全索引扫描", tone: "warn" });
    } else if (upperType && upperType !== "NULL") {
      badges.push({ label: `${accessType} 索引访问`, tone: "ok" });
    }

    if (/Using filesort/i.test(extra)) {
      filesorts++;
      if (severity === "ok") severity = "warn";
      badges.push({ label: "文件排序 (filesort)", tone: "warn" });
    }
    if (/Using temporary/i.test(extra)) {
      tempTables++;
      if (severity === "ok") severity = "warn";
      badges.push({ label: "临时表 (temporary)", tone: "warn" });
    }
    if (/Using index\b/i.test(extra) && !/Using index condition/i.test(extra)) {
      badges.push({ label: "覆盖索引", tone: "ok" });
    }

    if (rows !== null) totalEstimatedRows += rows;

    steps.push({
      id: `mysql-${idx}`,
      depth: 0,
      operation: selectType,
      objectName: table || undefined,
      accessType: accessType || undefined,
      chosenIndex: key || undefined,
      possibleIndexes: possibleKeys || undefined,
      estimatedRows: rows,
      filteredPct: filtered,
      cost: null,
      severity,
      badges,
      detail: extra || undefined,
    });
  });

  const summarySeverity: ExplainSeverity =
    fullTableScans > 0 ? "danger" : filesorts > 0 || tempTables > 0 || steps.some((s) => s.severity === "warn") ? "warn" : "ok";

  return { steps, fullTableScans, filesorts, tempTables, totalEstimatedRows, summarySeverity };
}

interface PgPlanNode {
  "Node Type"?: string;
  "Relation Name"?: string;
  "Alias"?: string;
  "Index Name"?: string;
  "Plan Rows"?: number;
  "Total Cost"?: number;
  "Filter"?: string;
  "Index Cond"?: string;
  "Hash Cond"?: string;
  "Sort Key"?: string[];
  Plans?: PgPlanNode[];
}

function parsePostgresExplain(result: QueryResult): Omit<ParsedExplainPlan, "sql" | "elapsedMs" | "referencedTables" | "rawResult"> | null {
  const firstCell = result.rows[0]?.[0];
  if (firstCell === undefined || firstCell === null) return null;
  let parsed: unknown = firstCell;
  if (typeof firstCell === "string") {
    try {
      parsed = JSON.parse(firstCell);
    } catch {
      return null;
    }
  }
  const rootWrapper = Array.isArray(parsed) ? parsed[0] : parsed;
  const rootPlan = (rootWrapper as { Plan?: PgPlanNode } | undefined)?.Plan;
  if (!rootPlan || typeof rootPlan !== "object") return null;

  const steps: ExplainStep[] = [];
  let fullTableScans = 0;
  let filesorts = 0;
  let tempTables = 0;
  let totalEstimatedRows = 0;
  let seq = 0;

  const visit = (node: PgPlanNode, depth: number) => {
    const nodeType = node["Node Type"] ?? "Plan";
    const rel = node["Relation Name"];
    const indexName = node["Index Name"];
    const rows = typeof node["Plan Rows"] === "number" ? node["Plan Rows"] : null;
    const cost = typeof node["Total Cost"] === "number" ? node["Total Cost"] : null;
    const badges: ExplainBadge[] = [];
    let severity: ExplainSeverity = "ok";

    if (nodeType === "Seq Scan") {
      fullTableScans++;
      severity = "danger";
      badges.push({ label: "Seq Scan 全表顺序扫描", tone: "danger" });
    } else if (/Index Only Scan/i.test(nodeType)) {
      badges.push({ label: "覆盖索引扫描", tone: "ok" });
    } else if (/Index Scan|Bitmap Heap Scan/i.test(nodeType)) {
      badges.push({ label: "命中索引", tone: "ok" });
    } else if (nodeType === "Sort") {
      filesorts++;
      severity = "warn";
      badges.push({ label: `Sort (${(node["Sort Key"] ?? []).join(", ")})`, tone: "warn" });
    } else if (nodeType === "Materialize") {
      tempTables++;
      severity = "warn";
      badges.push({ label: "物化临时结果", tone: "warn" });
    }

    if (rel && rows !== null) totalEstimatedRows += rows;

    const details = [
      node["Index Cond"] ? `Index Cond: ${node["Index Cond"]}` : "",
      node["Filter"] ? `Filter: ${node["Filter"]}` : "",
      node["Hash Cond"] ? `Hash Cond: ${node["Hash Cond"]}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    steps.push({
      id: `pg-${seq++}`,
      depth,
      operation: nodeType,
      objectName: rel,
      accessType: nodeType,
      chosenIndex: indexName,
      estimatedRows: rows,
      cost,
      severity,
      badges,
      detail: details || undefined,
    });

    for (const child of node.Plans ?? []) {
      visit(child, depth + 1);
    }
  };

  visit(rootPlan, 0);
  const summarySeverity: ExplainSeverity =
    fullTableScans > 0 ? "danger" : filesorts > 0 || tempTables > 0 ? "warn" : "ok";
  return { steps, fullTableScans, filesorts, tempTables, totalEstimatedRows, summarySeverity };
}

function parseSqliteExplain(result: QueryResult): Omit<ParsedExplainPlan, "sql" | "elapsedMs" | "referencedTables" | "rawResult"> {
  const cols = colIndexMap(result);
  const idIdx = cols.get("id") ?? 0;
  const parentIdx = cols.get("parent") ?? 1;
  const detailIdx = cols.get("detail") ?? result.columns.length - 1;

  const depthById = new Map<number, number>();
  const steps: ExplainStep[] = [];
  let fullTableScans = 0;
  let filesorts = 0;
  let tempTables = 0;

  result.rows.forEach((row, idx) => {
    const id = cellNum(row, idIdx) ?? idx;
    const parent = cellNum(row, parentIdx) ?? 0;
    const depth = parent > 0 && depthById.has(parent) ? (depthById.get(parent) ?? 0) + 1 : 0;
    depthById.set(id, depth);
    const detail = cellStr(row, detailIdx);

    const badges: ExplainBadge[] = [];
    let severity: ExplainSeverity = "ok";
    let objectName: string | undefined;
    let chosenIndex: string | undefined;

    const scanMatch = /^SCAN\s+(?:TABLE\s+)?([^\s(]+)/i.exec(detail);
    const searchMatch = /^SEARCH\s+(?:TABLE\s+)?([^\s(]+)(?:.*?USING\s+(?:COVERING\s+)?INDEX\s+([^\s(]+))?/i.exec(detail);

    if (scanMatch && !/USING\s+COVERING\s+INDEX/i.test(detail)) {
      objectName = scanMatch[1];
      fullTableScans++;
      severity = "danger";
      badges.push({ label: "SCAN 全表扫描", tone: "danger" });
    } else if (searchMatch) {
      objectName = searchMatch[1];
      chosenIndex = searchMatch[2];
      badges.push({
        label: /COVERING INDEX/i.test(detail) ? "命中覆盖索引" : /PRIMARY KEY/i.test(detail) ? "命中主键" : "命中索引",
        tone: "ok",
      });
    }
    if (/USE TEMP B-TREE FOR ORDER BY/i.test(detail)) {
      filesorts++;
      if (severity === "ok") severity = "warn";
      badges.push({ label: "临时 B-Tree 排序", tone: "warn" });
    } else if (/USE TEMP B-TREE/i.test(detail)) {
      tempTables++;
      if (severity === "ok") severity = "warn";
      badges.push({ label: "临时 B-Tree", tone: "warn" });
    }

    steps.push({
      id: `sqlite-${idx}`,
      depth,
      operation: detail.split(" ")[0] || "STEP",
      objectName,
      chosenIndex,
      severity,
      badges,
      detail,
    });
  });

  const summarySeverity: ExplainSeverity =
    fullTableScans > 0 ? "danger" : filesorts > 0 || tempTables > 0 ? "warn" : "ok";
  return { steps, fullTableScans, filesorts, tempTables, totalEstimatedRows: 0, summarySeverity };
}

function parseLineBasedExplain(result: QueryResult): Omit<ParsedExplainPlan, "sql" | "elapsedMs" | "referencedTables" | "rawResult"> {
  const steps: ExplainStep[] = [];
  let fullTableScans = 0;
  result.rows.forEach((row, idx) => {
    const line = row.map((v) => (v == null ? "" : String(v))).join(" ");
    const indent = /^(\s*)/.exec(line)?.[1].length ?? 0;
    const trimmed = line.trim();
    if (!trimmed) return;
    const badges: ExplainBadge[] = [];
    let severity: ExplainSeverity = "ok";
    if (/TABLE ACCESS FULL/i.test(trimmed)) {
      fullTableScans++;
      severity = "danger";
      badges.push({ label: "TABLE ACCESS FULL 全表扫描", tone: "danger" });
    } else if (/INDEX\s+(?:RANGE|UNIQUE|FAST FULL)\s+SCAN|PrimaryKey/i.test(trimmed)) {
      badges.push({ label: "索引过滤", tone: "ok" });
    }
    steps.push({
      id: `line-${idx}`,
      depth: Math.min(6, Math.floor(indent / 2)),
      operation: trimmed,
      severity,
      badges,
    });
  });
  return {
    steps,
    fullTableScans,
    filesorts: 0,
    tempTables: 0,
    totalEstimatedRows: 0,
    summarySeverity: fullTableScans > 0 ? "danger" : "ok",
  };
}

export function parseExplainPlan(
  sql: string,
  result: QueryResult,
  kind?: DbKind,
  defaultDatabase?: string,
  defaultSchema?: string,
): ParsedExplainPlan {
  const referencedTables = extractReferencedTables(sql, kind, defaultDatabase, defaultSchema);
  const colNames = result.columns.map((c) => c.name.toLowerCase());

  let core: Omit<ParsedExplainPlan, "sql" | "elapsedMs" | "referencedTables" | "rawResult">;
  if (kind === "postgres") {
    core = parsePostgresExplain(result) ?? parseLineBasedExplain(result);
  } else if (kind === "sqlite") {
    core = parseSqliteExplain(result);
  } else if (colNames.includes("select_type") && colNames.includes("type")) {
    core = parseMysqlExplain(result);
  } else {
    core = parseLineBasedExplain(result);
  }

  return {
    sql,
    elapsedMs: result.elapsedMs,
    referencedTables,
    rawResult: result,
    ...core,
  };
}

export function buildExplainAiPrompt(opts: {
  sql: string;
  kind?: DbKind;
  plan: ParsedExplainPlan;
  tableMetadata: {
    table: string;
    database?: string;
    columns: ColumnInfo[];
    indexes: IndexInfo[];
  }[];
}): string {
  const { sql, kind, plan, tableMetadata } = opts;
  const planLines = plan.steps.map((s) => {
    const parts = [
      `${"  ".repeat(s.depth)}- ${s.operation}`,
      s.objectName ? `表=${s.objectName}` : "",
      s.accessType ? `访问=${s.accessType}` : "",
      s.chosenIndex ? `命中索引=${s.chosenIndex}` : "未命中索引",
      s.possibleIndexes ? `候选索引=${s.possibleIndexes}` : "",
      s.estimatedRows != null ? `预估行数=${s.estimatedRows}` : "",
      s.cost != null ? `代价=${s.cost}` : "",
      s.detail ? `备注=${s.detail}` : "",
    ].filter(Boolean);
    return parts.join(" | ");
  });

  const schemaBlocks = tableMetadata.map((meta) => {
    const cols = meta.columns
      .slice(0, 40)
      .map((c) => `${c.name} ${c.dataType}${c.isPrimaryKey ? " PK" : ""}`)
      .join(", ");
    const idxs =
      meta.indexes.length > 0
        ? meta.indexes
            .map((ix) => `${ix.name}(${ix.columns.join(", ")})${ix.primary ? " [PK]" : ix.unique ? " [UNIQUE]" : ""}`)
            .join("; ")
        : "（暂无索引）";
    return `表 ${meta.database ? `${meta.database}.` : ""}${meta.table}:\n  字段: ${cols}\n  现有索引: ${idxs}`;
  });

  return [
    `请帮我诊断下面这条 ${kind ?? "SQL"} 查询的执行计划，找出性能瓶颈并给出具体的优化方案（包括等价 SQL 改写建议和可直接执行的 CREATE INDEX 语句，注意避开已存在的重复索引）：`,
    "",
    "### 原始 SQL",
    "```sql",
    sql,
    "```",
    "",
    `### 执行计划摘要（全表扫描: ${plan.fullTableScans} 处，排序开销: ${plan.filesorts} 处，临时表: ${plan.tempTables} 处）`,
    "```text",
    planLines.join("\n") || "（无步骤输出）",
    "```",
    ...(schemaBlocks.length > 0 ? ["", "### 相关表结构与现有索引", "```text", schemaBlocks.join("\n\n"), "```"] : []),
  ].join("\n");
}
