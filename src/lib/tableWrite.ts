import { rowAt, type GridData } from "./rowPages";
import type { Cell, ColumnInfo, DbKind, EditDraft, UpdateCellRequest } from "../types";
import { buildCellRequest, rowKeyOf } from "./tableEditing";
import { buildColumnUpdates, buildRowDelete, buildRowInsert, qualifiedTable, quoteIdent, rowPredicate, sqlLiteral } from "./sql";
import type { TranslationKey } from "../i18n";

export interface GridChanges {
  edits: EditDraft[];
  columns: { column: number; value: Cell }[];
  inserts: (Cell | undefined)[][];
  deletes: number[];
}

export interface WriteTarget {
  connId: string;
  database: string;
  schema: string;
  table: string;
  kind?: DbKind;
  transactional: boolean;
}

type Translate = (key: TranslationKey) => string;
export function supportsAtomicWrites(kind?: DbKind, manual?: boolean, engine?: string | null) {
  if (manual === false) return false;
  return kind === "sqlite" || kind === "postgres" ||
    ((kind === "mysql" || kind === "mariadb") && manual === true && engine?.toLowerCase() === "innodb");
}

/** Retain the primary key and the original values of every edited field.
 * Combining one row into one statement also keeps keyless row locators stable. */
function guardedRowUpdate(target: WriteTarget, edits: UpdateCellRequest[]) {
  const { kind, database, schema, table } = target;
  const conditions = new Map(Object.entries(edits[0].primaryKey));
  const assignments = edits.map(edit => {
    conditions.set(edit.column, edit.oldValue);
    return quoteIdent(kind, edit.column) + " = " + sqlLiteral(edit.newValue, kind);
  });
  const where = Array.from(conditions, ([name, value]) => rowPredicate(kind, name, value));
  return "UPDATE " + qualifiedTable(kind, database, schema, table) +
    " SET " + assignments.join(", ") + " WHERE " + where.join(" AND ");
}

export function planTableWrite(target: WriteTarget, metadata: ColumnInfo[], result: GridData,
  where: string, changes: GridChanges, t: Translate) {
  const { connId, database, schema, table, kind, transactional } = target;
  const names = result.columns.map(column => column.name);
  const key = rowKeyOf(metadata);
  const deleted = new Set(changes.deletes);
  const updates = new Map<number, UpdateCellRequest[]>();
  const assignments = changes.columns.map(({ column, value }) => ({ column: names[column], value }));
  const staged = new Set(assignments.map(item => item.column));
  if (names.length !== new Set(names).size || assignments.some(item => !item.column)
    || staged.size !== assignments.length || changes.inserts.some(row => row.length > names.length)) {
    throw new Error(t("data.shapeChanged"));
  }
  for (const edit of changes.edits) {
    if (deleted.has(edit.row)) continue;
    const request = buildCellRequest(connId, database, schema, table, metadata, result, edit.row, edit.column, edit.newValue);
    if (staged.has(request.column)) throw new Error(t("edit.columnConflict"));
    const group = updates.get(edit.row) ?? [];
    group.push(request);
    updates.set(edit.row, group);
  }
  if (deleted.size || updates.size) {
    if (!key.columns.length || (key.wholeRow && !transactional)) throw new Error(t("edit.uniqueRequired"));
    if (key.columns.some(name => staged.has(name))) throw new Error(t("edit.separateKeys"));
  }
  const statements: string[] = [];
  const expect: (number | null)[] = [];
  const add = (sql: string, count: number | null) => { statements.push(sql); expect.push(count); };
  if (assignments.length) add(buildColumnUpdates(kind, database, schema, table, assignments, where), null);
  for (const index of deleted) {
    const row = rowAt(result.rows, index);
    const values = Object.fromEntries(key.columns.map(name => {
      const i = names.indexOf(name);
      if (i < 0 || row?.[i] === undefined) throw new Error(t("edit.uniqueRequired"));
      return [name, row[i]];
    }));
    // A partial row locator must prove uniqueness. Never pick an arbitrary first match.
    add(buildRowDelete(kind, database, schema, table, values, key.wholeRow), 1);
  }
  const groups = [...updates.values()];
  const bound = !statements.length && !changes.inserts.length && !key.wholeRow &&
    groups.every(group => group.length === 1) ? groups.flat() : [];
  if (!bound.length) for (const group of groups) add(guardedRowUpdate(target, group), 1);
  for (const row of changes.inserts) {
    const sql = buildRowInsert(kind, database, schema, table, names, row);
    if (!sql) throw new Error(t("edit.noValues"));
    add(sql, 1);
  }
  return { bound, statements, expect, assignments };
}
