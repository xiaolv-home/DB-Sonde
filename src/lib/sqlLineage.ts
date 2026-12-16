/* SQL table & view lineage parser.
 *
 * Accurately extracts upstream table/view references from SELECT queries and
 * `CREATE [OR REPLACE] [...] VIEW ... AS SELECT ...` DDL definitions across
 * MySQL (including `/*!50001 ... * /` conditional comments and backtick qualifiers),
 * PostgreSQL, SQLite, ClickHouse, and Oracle:
 * - Excludes CTE names introduced by `WITH [RECURSIVE] cte AS (...)`
 * - Excludes expression-level `FROM` inside `EXTRACT(... FROM ...)`, `TRIM(... FROM ...)`, `SUBSTRING(... FROM ...)`
 * - Supports multi-part identifiers (`db.table`, `catalog.schema.table`), comma-joins, subqueries, and `UNION`s.
 */
import type { DbKind } from "../types";
import { dialectFor } from "./databaseDialect";

export interface SqlTableRef {
  database: string;
  schema: string;
  table: string;
  /** Normalized identity key: `${database}\u0001${schema}\u0001${table}` (lowercased for case-insensitive matching). */
  id: string;
}

type TokKind = "word" | "ident" | "dot" | "comma" | "lparen" | "rparen" | "semi" | "other";

interface Tok {
  kind: TokKind;
  value: string;
  upper: string;
}

function preprocessMysqlConditionalComments(sql: string): string {
  // MySQL SHOW CREATE VIEW wraps clauses inside /*!50001 ... */; unwrap them while stripping normal /* ... */ comments.
  return sql.replace(/\/\*!(\d+)?([\s\S]*?)\*\//g, (_m, _ver, inner: string) => ` ${inner} `);
}

function tokenizeSql(rawSql: string, kind?: DbKind): Tok[] {
  const sql = preprocessMysqlConditionalComments(rawSql);
  const hashComment = kind === "mysql" || kind === "mariadb" || kind === "clickhouse" || kind === undefined;
  const out: Tok[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl < 0 ? sql.length : nl + 1;
      continue;
    }
    if (hashComment && ch === "#") {
      const nl = sql.indexOf("\n", i + 1);
      i = nl < 0 ? sql.length : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      continue;
    }
    // Single-quoted string literal -> skip as 'other'
    if (ch === "'") {
      i++;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (sql[i] === "\\" && (kind === "mysql" || kind === "mariadb" || kind === "clickhouse")) {
          i += 2;
          continue;
        }
        i++;
      }
      out.push({ kind: "other", value: "''", upper: "''" });
      continue;
    }
    // Quoted identifiers: `...`, "...", [...]
    if (ch === "`" || ch === '"' || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      i++;
      let ident = "";
      while (i < sql.length) {
        if (sql[i] === close) {
          if (close !== "]" && sql[i + 1] === close) {
            ident += close;
            i += 2;
            continue;
          }
          i++;
          break;
        }
        ident += sql[i];
        i++;
      }
      out.push({ kind: "ident", value: ident, upper: ident.toUpperCase() });
      continue;
    }
    if (ch === ".") {
      out.push({ kind: "dot", value: ".", upper: "." });
      i++;
      continue;
    }
    if (ch === ",") {
      out.push({ kind: "comma", value: ",", upper: "," });
      i++;
      continue;
    }
    if (ch === "(") {
      out.push({ kind: "lparen", value: "(", upper: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      out.push({ kind: "rparen", value: ")", upper: ")" });
      i++;
      continue;
    }
    if (ch === ";") {
      out.push({ kind: "semi", value: ";", upper: ";" });
      i++;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let word = "";
      while (i < sql.length && /[A-Za-z0-9_$]/.test(sql[i])) {
        word += sql[i];
        i++;
      }
      out.push({ kind: "word", value: word, upper: word.toUpperCase() });
      continue;
    }
    out.push({ kind: "other", value: ch, upper: ch });
    i++;
  }
  return out;
}

const STOP_CLAUSE_WORDS = new Set([
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "WINDOW",
  "QUALIFY",
  "ON",
  "USING",
  "SET",
  "VALUES",
  "INTO",
  "LEFT",
  "RIGHT",
  "INNER",
  "OUTER",
  "FULL",
  "CROSS",
  "NATURAL",
  "STRAIGHT_JOIN",
  "JOIN",
  "PREWHERE",
  "FINAL",
  "SAMPLE",
  "SETTINGS",
  "FOR",
]);

const EXPR_FROM_FUNCTIONS = new Set(["EXTRACT", "TRIM", "BTRIM", "LTRIM", "RTRIM", "SUBSTRING", "SUBSTR", "OVERLAY"]);

function isNameToken(tok: Tok | undefined): boolean {
  return !!tok && (tok.kind === "word" || tok.kind === "ident");
}

/** Strip leading `CREATE [OR REPLACE] [... VIEW] <name> [(col_list)] AS` header from view DDL so we only scan its query body. */
function sliceViewQueryStart(tokens: Tok[]): number {
  if (tokens[0]?.upper !== "CREATE") return 0;
  let i = 1;
  // Find the top-level VIEW keyword (handle MATERIALIZED VIEW, FORCE EDITIONABLE VIEW, DEFINER=`u`@`h` VIEW, etc.)
  let depth = 0;
  let viewIdx = -1;
  while (i < tokens.length) {
    if (tokens[i].kind === "lparen") depth++;
    else if (tokens[i].kind === "rparen") depth = Math.max(0, depth - 1);
    else if (depth === 0 && tokens[i].upper === "VIEW") {
      viewIdx = i;
      break;
    }
    i++;
  }
  if (viewIdx < 0) return 0;

  // After VIEW comes [IF NOT EXISTS] <qualified_view_name> [(column_list)] AS <query>
  i = viewIdx + 1;
  if (tokens[i]?.upper === "IF" && tokens[i + 1]?.upper === "NOT" && tokens[i + 2]?.upper === "EXISTS") {
    i += 3;
  }
  // Skip view name (`db.view`)
  while (isNameToken(tokens[i])) {
    i++;
    if (tokens[i]?.kind === "dot") i++;
    else break;
  }
  // Optional column list `(c1, c2, ...)` before AS (PostgreSQL / MySQL / ClickHouse / Oracle)
  while (i < tokens.length) {
    if (tokens[i].kind === "lparen") {
      let d = 1;
      i++;
      while (i < tokens.length && d > 0) {
        if (tokens[i].kind === "lparen") d++;
        else if (tokens[i].kind === "rparen") d--;
        i++;
      }
      continue;
    }
    if (tokens[i].upper === "AS") {
      return i + 1;
    }
    i++;
  }
  return 0;
}

function makeRef(
  parts: string[],
  kind: DbKind | undefined,
  defaultDatabase = "",
  defaultSchema = "",
): SqlTableRef | null {
  const clean = parts.map((p) => p.trim()).filter(Boolean);
  if (clean.length === 0) return null;
  const ns = dialectFor(kind).namespace;

  let database = defaultDatabase;
  let schema = defaultSchema || (kind === "sqlite" ? "main" : "");
  let table = "";

  if (clean.length === 1) {
    table = clean[0];
  } else if (clean.length === 2) {
    if (ns === "schema") {
      schema = clean[0];
      table = clean[1];
    } else if (kind === "sqlite") {
      schema = clean[0];
      table = clean[1];
    } else {
      database = clean[0];
      table = clean[1];
    }
  } else {
    database = clean[clean.length - 3];
    schema = clean[clean.length - 2];
    table = clean[clean.length - 1];
  }

  // Exclude system dummy tables like DUAL
  if (table.toUpperCase() === "DUAL" && clean.length === 1) return null;

  const id = `${database.toLowerCase()}\u0001${schema.toLowerCase()}\u0001${table.toLowerCase()}`;
  return { database, schema, table, id };
}

export function extractReferencedTables(
  sql: string,
  kind?: DbKind,
  defaultDatabase = "",
  defaultSchema = "",
): SqlTableRef[] {
  const allTokens = tokenizeSql(sql, kind);
  const startIdx = sliceViewQueryStart(allTokens);
  const tokens = startIdx > 0 ? allTokens.slice(startIdx) : allTokens;

  // Step 1: Collect all CTE names (`WITH [RECURSIVE] cte_name [(cols)] AS (...) , cte2 AS (...)`)
  const cteNames = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].upper !== "WITH") continue;
    let j = i + 1;
    if (tokens[j]?.upper === "RECURSIVE") j++;
    while (j < tokens.length) {
      if (!isNameToken(tokens[j])) break;
      const cteName = tokens[j].value.toLowerCase();
      j++;
      // Optional column list `cte(a, b)`
      if (tokens[j]?.kind === "lparen") {
        let d = 1;
        j++;
        while (j < tokens.length && d > 0) {
          if (tokens[j].kind === "lparen") d++;
          else if (tokens[j].kind === "rparen") d--;
          j++;
        }
      }
      // ClickHouse allows `WITH expr AS alias` — only treat `name AS (SELECT ...)` as a table CTE!
      if (tokens[j]?.upper === "AS") {
        let k = j + 1;
        if (tokens[k]?.upper === "MATERIALIZED" || (tokens[k]?.upper === "NOT" && tokens[k + 1]?.upper === "MATERIALIZED")) {
          k += tokens[k].upper === "NOT" ? 2 : 1;
        }
        if (tokens[k]?.kind === "lparen") {
          cteNames.add(cteName);
          let d = 1;
          k++;
          while (k < tokens.length && d > 0) {
            if (tokens[k].kind === "lparen") d++;
            else if (tokens[k].kind === "rparen") d--;
            k++;
          }
          j = k;
          if (tokens[j]?.kind === "comma") {
            j++;
            continue;
          }
        }
      }
      break;
    }
  }

  // Step 2: Track parenthesis stack to distinguish `EXTRACT(... FROM ...)` from table `FROM` / `JOIN`,
  // and handle MySQL parenthesized join trees `FROM (db.t1 JOIN db.t2 ON (...))`.
  const parenStack: { exprFunc: boolean; inFromClause: boolean }[] = [];
  const refs: SqlTableRef[] = [];
  const seen = new Set<string>();

  const readTableAt = (pos: number): number => {
    let k = pos;
    if (tokens[k]?.upper === "LATERAL" || tokens[k]?.upper === "ONLY") k++;
    // Parenthesized subquery or MySQL parenthesized join `(t1 JOIN t2 ...)`: let main loop enter `(`
    if (tokens[k]?.kind === "lparen") return k;
    if (!isNameToken(tokens[k])) return k;

    const parts: string[] = [tokens[k].value];
    k++;
    while (tokens[k]?.kind === "dot" && isNameToken(tokens[k + 1])) {
      parts.push(tokens[k + 1].value);
      k += 2;
    }
    // Table-valued function call `FROM unnest(...)` -> skip if 1-part name followed immediately by `(`
    if (parts.length === 1 && tokens[k]?.kind === "lparen") {
      return k;
    }
    if (parts.length === 1 && cteNames.has(parts[0].toLowerCase())) {
      return k;
    }
    const ref = makeRef(parts, kind, defaultDatabase, defaultSchema);
    if (ref && !seen.has(ref.id)) {
      seen.add(ref.id);
      refs.push(ref);
    }
    // Skip optional table alias `[AS] alias` so comma-joins `FROM t1 a, t2 b` can be read cleanly
    if (tokens[k]?.upper === "AS") {
      k++;
      if (isNameToken(tokens[k])) k++;
    } else if (tokens[k]?.kind === "word" && !STOP_CLAUSE_WORDS.has(tokens[k].upper)) {
      k++;
    }
    return k;
  };

  let inFromList = false;
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.kind === "lparen") {
      const prev = tokens[i - 1];
      const exprFunc = !!prev && prev.kind === "word" && EXPR_FROM_FUNCTIONS.has(prev.upper);
      const fromGrouping = inFromList && tokens[i + 1]?.upper !== "SELECT" && tokens[i + 1]?.upper !== "WITH";
      parenStack.push({ exprFunc, inFromClause: fromGrouping });
      inFromList = false;
      i++;
      if (fromGrouping) {
        i = readTableAt(i);
        inFromList = true;
      }
      continue;
    }
    if (tok.kind === "rparen") {
      const popped = parenStack.pop();
      inFromList = popped?.inFromClause ?? false;
      i++;
      continue;
    }
    if (tok.kind === "semi") {
      inFromList = false;
      i++;
      continue;
    }

    const insideExprFromFunc = parenStack.length > 0 && parenStack[parenStack.length - 1].exprFunc;
    if (!insideExprFromFunc && (tok.upper === "FROM" || tok.upper === "JOIN" || tok.upper === "STRAIGHT_JOIN")) {
      i = readTableAt(i + 1);
      inFromList = tok.upper === "FROM";
      continue;
    }

    if (inFromList && tok.kind === "comma") {
      i = readTableAt(i + 1);
      continue;
    }

    if (inFromList && tok.kind === "word" && STOP_CLAUSE_WORDS.has(tok.upper)) {
      inFromList = false;
    }
    i++;
  }

  return refs;
}

/** Infer warehouse layer tag (`ADS` / `DWS` / `DWD` / `ODS` / `DIM`) from database or object name when present. */
export function inferWarehouseLayer(database: string, table: string): string | null {
  const probe = `${database}_${table}`.toLowerCase();
  for (const layer of ["ads", "dws", "dwd", "ods", "dim", "stg"]) {
    if (new RegExp(`(?:^|[_\\.])${layer}(?:[_\\.]|$)`).test(probe)) {
      return layer.toUpperCase();
    }
  }
  return null;
}
