import GridWindowEnabled from "./GridWindowContext";
import { useContext, useEffect, useMemo, useState } from "react";
import type { Cell } from "../types";
import { tryWriteClipboardText } from "../lib/clipboard";
import {
  aggregateSteps, lineAggregate, rectBounds, selectionTsvLines,
  type AggFn, type Bounds, type LineAggregate, type Pos, type Rect,
} from "./resultGridModel";

export function useGridSummary(ranges: Rect[], numeric: boolean[], value: (r: number, c: number) => Cell, fn: AggFn) {
  const enabled = useContext(GridWindowEnabled);
  const job = useMemo(() => {
    if (!enabled || ranges.length !== 1) return null;
    const b = rectBounds(ranges[0]);
    return b.r1 - b.r0 >= 4096 || b.c1 - b.c0 >= 4096 ? { key: Symbol(), ranges, numeric, value, fn } : null;
  }, [enabled, ranges, numeric, value, fn]);
  const [completed, setCompleted] = useState<{ key: symbol; summary: LineAggregate | null }>();
  useEffect(() => {
    if (!job) return;
    const parts = aggregateSteps(job.ranges, job.numeric, job.value, job.fn);
    const advance = () => {
      const step = parts.next();
      if (step.done) setCompleted({ key: job.key, summary: step.value });
      else timer = setTimeout(advance, 0);
    };
    let timer = setTimeout(advance, 50);
    return () => clearTimeout(timer);
  }, [job]);
  return useMemo(() => !enabled ? null : job ? (completed?.key === job.key ? completed.summary : null)
    : lineAggregate(ranges, numeric, value, fn), [enabled, job, completed, ranges, numeric, value, fn]);
}

// The system clipboard carries interoperable TSV. Keep the sparse shape for
// in-app round trips only, invalidating it when the clipboard content changes.
// Never retain a second copy of potentially large or sensitive cell values.
async function fingerprint(text: string) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest).join(".");
}

let sparse: { digest: string; ranges: Rect[] } | undefined;
let generation = 0;

export async function copiedMask(text: string) {
  const current = sparse;
  if (!current) return;
  const matches = current.digest === await fingerprint(text);
  if (current !== sparse) return;
  if (!matches) sparse = undefined;
  return sparse?.ranges;
}

export async function copyGrid(bounds: Bounds, ranges: Rect[],
  selected: (r: number, c: number) => boolean, value: (r: number, c: number) => Cell) {
  const request = ++generation;
  const width = bounds.c1 - bounds.c0 + 1;
  const stride = Math.max(1, Math.floor(8192 / width));
  const chunks: string[] = [];
  for (let row = bounds.r0; row <= bounds.r1; row += stride) {
    if (chunks.length) await new Promise(resolve => setTimeout(resolve, 0));
    if (request !== generation) return;
    const end = Math.min(bounds.r1, row + stride - 1);
    chunks.push(selectionTsvLines({ ...bounds, r0: row }, end, selected, value).join("\n"));
  }
  const text = chunks.join("\n");
  const digest = ranges.length > 1 && globalThis.crypto?.subtle ? await fingerprint(text) : undefined;
  if (request !== generation) return;
  if (!await tryWriteClipboardText(text)) throw new Error("Clipboard unavailable");
  if (request !== generation) return;
  const relative = (p: Pos) => ({ r: p.r - bounds.r0, c: p.c - bounds.c0 });
  sparse = digest ? { digest, ranges: ranges.map(({ a, b }) => ({ a: relative(a), b: relative(b) })) } : undefined;
}
