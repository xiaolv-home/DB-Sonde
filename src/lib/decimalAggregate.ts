import type { Cell } from "../types";

export type AggFn = "sum" | "avg" | "median" | "min" | "max" | "count";
export interface LineAggregate { count: number; value: number | string }

function decimal(value: Cell) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return { digits: BigInt(value), scale: 0 };
  if (typeof value !== "number" && typeof value !== "string") return;
  const raw = String(value).trim();
  if (!raw || raw.length > 1024) return;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!match || !(match[2] || match[3])) return;
  const scale = (match[3]?.length ?? 0) - Number(match[4] ?? 0);
  if (Math.abs(scale) > 1024) return;
  const digits = BigInt(match[1] + match[2] + (match[3] ?? ""));
  return { digits: scale < 0 ? digits * 10n ** BigInt(-scale) : digits, scale: Math.max(0, scale) };
}

function render(digits: bigint, scale: number, divisor: number) {
  if (divisor !== 1) {
    const extra = 18;
    const div = BigInt(divisor);
    const half = (digits < 0n ? -div : div) / 2n;
    digits = (digits * 10n ** BigInt(extra) + half) / div;
    scale += extra;
  }
  const sign = digits < 0n ? "-" : "";
  const text = (digits < 0n ? -digits : digits).toString().padStart(scale + 1, "0");
  const point = text.length - scale;
  const fraction = text.slice(point).replace(/0+$/, "");
  const exact = sign + text.slice(0, point) + (fraction ? "." + fraction : "");
  const n = Number(exact);
  return String(n) === exact && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : exact;
}

/** Use a shared decimal scale. Only median retains the input observations. */
export function accumulator(fn: AggFn) {
  let count = 0, scale = 0, value = 0n;
  const values: bigint[] | undefined = fn === "median" ? [] : undefined;
  return {
    add(cell: Cell) {
      const next = decimal(cell);
      if (!next) return;
      count++;
      if (fn === "count") return;
      if (next.scale > scale) {
        const factor = 10n ** BigInt(next.scale - scale);
        value *= factor;
        if (values) for (let i = 0; i < values.length; i++) values[i] *= factor;
        scale = next.scale;
      }
      const n = next.scale === scale ? next.digits : next.digits * 10n ** BigInt(scale - next.scale);
      if (values) values.push(n);
      else if (fn === "min") value = count === 1 || n < value ? n : value;
      else if (fn === "max") value = count === 1 || n > value ? n : value;
      else value += n;
    },
    finish(): LineAggregate | null {
      if (!count) return null;
      if (fn === "count") return { count, value: count };
      let divisor = fn === "avg" ? count : 1;
      if (values) {
        values.sort((a, b) => a === b ? 0 : a < b ? -1 : 1);
        const mid = Math.floor(count / 2);
        value = values[mid];
        if (count % 2 === 0) { value += values[mid - 1]; divisor = 2; }
      }
      return { count, value: render(value, scale, divisor) };
    },
  };
}

export function formatAgg(value: number | string) {
  if (typeof value === "number" && !Number.isFinite(value)) return "—";
  const [integer, fraction] = String(value).split(".");
  if (/e/i.test(integer) || /e/i.test(fraction ?? "")) return String(value);
  const formatted = BigInt(integer).toLocaleString();
  if (!fraction) return formatted;
  const point = new Intl.NumberFormat().formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
  return (integer === "-0" ? "-0" : formatted) + point + fraction;
}
