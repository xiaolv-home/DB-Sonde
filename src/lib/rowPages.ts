import type { Cell, ColumnMeta } from "../types";

type Chunk = { start: number; rows: Cell[][] };

/** Immutable page directory. Appending shares prior row arrays with the previous render. */
export class RowPages {
  constructor(private readonly chunks: Chunk[] = [], readonly length = 0) {}

  append(page: Cell[][]) {
    if (!page.length) return this;
    return new RowPages([...this.chunks, { start: this.length, rows: page }], this.length + page.length);
  }

  at(index: number): Cell[] | undefined {
    if (index < 0 || index >= this.length) return;
    let lo = 0, hi = this.chunks.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.chunks[mid].start > index) hi = mid;
      else lo = mid;
    }
    const chunk = this.chunks[lo];
    return chunk.rows[index - chunk.start];
  }

  find(match: (row: Cell[]) => boolean) {
    for (const chunk of this.chunks) {
      const row = chunk.rows.find(match);
      if (row) return row;
    }
  }
}

export type GridData = { columns: ColumnMeta[]; rows: Cell[][] | RowPages };
export function rowAt(rows: GridData["rows"], index: number) {
  return Array.isArray(rows) ? rows[index] : rows.at(index);
}

/** Keep the visible page and one look-ahead page on refresh. No invisible tail re-fetch. */
export function refreshLimit(pageSize: number, loaded: number, firstVisible?: number) {
  if (firstVisible === undefined) return Math.max(pageSize, loaded);
  return Math.max(pageSize, Math.min(loaded, (Math.floor(firstVisible / pageSize) + 2) * pageSize));
}
