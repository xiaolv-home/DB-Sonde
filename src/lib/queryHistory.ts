import { nanoid } from "nanoid";
import { api } from "./api";
import { inTauri } from "./mockBackend";
import { isRecord, storedRepository } from "./storedRepository";

export const MAX_HISTORY_ENTRIES = 500;
export const MAX_HISTORY_SQL_CHARS = 65_536;
export const QUERY_HISTORY_STORAGE_KEY = "sonde.queryHistory.v1";

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  connId: string;
  connName: string;
  database?: string;
  executedAt: number;
  elapsedMs: number;
  rowCount: number | null;
  status: "ok" | "error";
  error?: string;
}

export interface QueryHistoryInput {
  sql: string;
  connId: string;
  connName: string;
  database?: string;
  executedAt?: number;
  elapsedMs: number;
  rowCount: number | null;
  status: "ok" | "error";
  error?: string;
}

export interface QueryHistoryFilter {
  query?: string;
  connId?: string;
  status?: "all" | "ok" | "error";
}

function isHistoryEntry(value: unknown): value is QueryHistoryEntry {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.sql === "string" &&
    value.sql.length > 0 &&
    typeof value.connId === "string" &&
    typeof value.connName === "string" &&
    (value.database === undefined || typeof value.database === "string") &&
    typeof value.executedAt === "number" &&
    Number.isFinite(value.executedAt) &&
    typeof value.elapsedMs === "number" &&
    Number.isFinite(value.elapsedMs) &&
    (value.rowCount === null || (typeof value.rowCount === "number" && Number.isFinite(value.rowCount))) &&
    (value.status === "ok" || value.status === "error") &&
    (value.error === undefined || typeof value.error === "string")
  );
}

function isHistoryList(value: unknown): value is QueryHistoryEntry[] {
  return Array.isArray(value) && value.every(isHistoryEntry);
}

const fallbackRepo = storedRepository<QueryHistoryEntry[]>(
  QUERY_HISTORY_STORAGE_KEY,
  () => [],
  isHistoryList,
);

let cachedEntries: QueryHistoryEntry[] | null = null;
let loadPromise: Promise<QueryHistoryEntry[]> | null = null;
const listeners = new Set<(entries: QueryHistoryEntry[]) => void>();

function notify(entries: QueryHistoryEntry[]): void {
  for (const listener of listeners) {
    listener(entries);
  }
}

/** Avoid storing authentication statements or token-bearing requests at all. */
const SENSITIVE = /\b(?:identified\s+by|password|passwd|access[_-]?token|api[_-]?key|secret[_-]?key|authorization|bearer|private[_-]?key)\b|:\/\/[^/\s:@]+:[^/\s@]+@/i;
const HISTORY_BYTES = 9 * 1024 * 1024;
const sizes = new WeakMap<QueryHistoryEntry, number>();
function retained(entries: QueryHistoryEntry[]) {
  const result: QueryHistoryEntry[] = [];
  let total = 2;
  for (const entry of entries) {
    const bytes = sizes.get(entry) ?? new TextEncoder().encode(JSON.stringify(entry)).length + 1;
    sizes.set(entry, bytes);
    total += bytes;
    if (total > HISTORY_BYTES || result.length >= MAX_HISTORY_ENTRIES) break;
    result.push(entry);
  }
  return result;
}

function normalizeSqlForDedup(sql: string): string {
  // Preserve whitespace inside string literals and comments.
  return /['"\x60$]|--|\/\*/.test(sql) ? sql.trim() : sql.trim().replace(/\s+/g, " ");
}

function historyError(message: string | undefined) {
  if (!message || SENSITIVE.test(message)) return undefined;
  return message.slice(0, 2000).replace(/'[^']*'|"[^"]*"|\b\d{7,}\b/g, "…");
}

/** Pure state transition: prepend or coalesce consecutive identical executions, capped at MAX_HISTORY_ENTRIES. */
export function appendHistoryEntry(
  current: readonly QueryHistoryEntry[],
  input: QueryHistoryInput,
): QueryHistoryEntry[] {
  const trimmed = input.sql.trim();
  if (!trimmed || SENSITIVE.test(trimmed)) return [...current];
  const clippedSql =
    trimmed.length > MAX_HISTORY_SQL_CHARS ? `${trimmed.slice(0, MAX_HISTORY_SQL_CHARS)}\n-- [truncated]` : trimmed;
  const executedAt = input.executedAt ?? Date.now();
  const entry: QueryHistoryEntry = {
    id: nanoid(10),
    sql: clippedSql,
    connId: input.connId,
    connName: input.connName,
    database: input.database || undefined,
    executedAt,
    elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
    rowCount: input.rowCount,
    status: input.status,
    error: historyError(input.error),
  };

  const head = current[0];
  if (
    head &&
    head.connId === entry.connId &&
    (head.database ?? "") === (entry.database ?? "") &&
    normalizeSqlForDedup(head.sql) === normalizeSqlForDedup(entry.sql)
  ) {
    const merged: QueryHistoryEntry = { ...entry, id: head.id };
    return [merged, ...current.slice(1, MAX_HISTORY_ENTRIES)];
  }
  return [entry, ...current.slice(0, MAX_HISTORY_ENTRIES - 1)];
}

/** Pure search & filter across SQL text, connection name, database name, and error message. */
export function filterQueryHistory(
  entries: readonly QueryHistoryEntry[],
  filter: QueryHistoryFilter,
): QueryHistoryEntry[] {
  const keyword = filter.query?.trim().toLowerCase() ?? "";
  const connId = filter.connId ?? "";
  const status = filter.status ?? "all";

  return entries.filter((item) => {
    if (connId && item.connId !== connId) return false;
    if (status !== "all" && item.status !== status) return false;
    if (!keyword) return true;
    return (
      item.sql.toLowerCase().includes(keyword) ||
      item.connName.toLowerCase().includes(keyword) ||
      (item.database?.toLowerCase().includes(keyword) ?? false) ||
      (item.error?.toLowerCase().includes(keyword) ?? false)
    );
  });
}

async function persist(entries: QueryHistoryEntry[]) {
  if (inTauri) await api.saveQueryHistory(entries);
  else await fallbackRepo.save(entries);
}

async function readHistory() {
  const raw = inTauri ? await api.loadQueryHistory() : null;
  const original = raw ?? fallbackRepo.load();
  if (!isHistoryList(original)) throw new Error("Invalid history. Original data retained.");
  const safe = retained(original.filter(entry => !SENSITIVE.test(entry.sql))
    .map(entry => ({ ...entry, error: historyError(entry.error) })));
  if (inTauri && ((raw == null && original.length) || safe.length !== original.length ||
    safe.some((entry, i) => entry.error !== original[i].error))) {
    await persist(safe);
  }
  if (inTauri) localStorage.removeItem(QUERY_HISTORY_STORAGE_KEY);
  cachedEntries = safe;
  return safe;
}

export async function loadQueryHistory(): Promise<QueryHistoryEntry[]> {
  await tail;
  return currentEntries();
}

async function currentEntries(): Promise<QueryHistoryEntry[]> {
  if (cachedEntries) return cachedEntries;
  loadPromise ??= readHistory().finally(() => { loadPromise = null; });
  return loadPromise;
}

// Serialise read/modify/write. Bursts share one native write, and deletes cannot
// be undone by a late response from a previous execution.
let tail: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: QueryHistoryEntry[] | undefined;
function serial(work: () => Promise<void>) {
  const task = tail.then(work);
  tail = task.catch(() => { /* Caller handles the failed write. Allow retries. */ });
  return task;
}

export function flushQueryHistory() {
  return serial(async () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending) {
      await persist(pending);
      pending = undefined;
    }
  });
}

export function recordQueryHistory(input: QueryHistoryInput, onError?: () => void): Promise<void> {
  if (!input.sql.trim() || SENSITIVE.test(input.sql)) return Promise.resolve();
  return serial(async () => {
    const existing = await currentEntries();
    pending = cachedEntries = retained(appendHistoryEntry(existing, input));
    notify(pending);
    if (!timer) timer = setTimeout(() => { void flushQueryHistory().catch(() => onError?.()); }, 180);
  }).catch(() => onError?.());
}

function deleteEntries(keep: (entry: QueryHistoryEntry) => boolean) {
  return serial(async () => {
    const next = (await currentEntries()).filter(keep);
    await persist(next);
    pending = undefined;
    cachedEntries = next;
    notify(next);
  });
}
export function removeQueryHistoryEntry(id: string) {
  return deleteEntries(entry => entry.id !== id);
}
export function clearQueryHistory() {
  return deleteEntries(() => false);
}

export function subscribeQueryHistory(listener: (entries: QueryHistoryEntry[]) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset in-memory cache (for isolated unit tests). */
export function resetQueryHistoryCacheForTests(): void {
  clearTimeout(timer);
  timer = undefined;
  pending = undefined;
  cachedEntries = null;
  loadPromise = null;
}
