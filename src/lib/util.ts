import type { Data, ISODate, Month, Op, Paise, Row } from "./types";

// ---------- money ----------
/** "1,234.5" -> 123450. Returns null for anything that is not a sensible positive amount. */
export function parseAmount(s: string): Paise | null {
  const t = s.replace(/[₹,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [r, p = ""] = t.split(".");
  const v = Number(r) * 100 + Number(p.padEnd(2, "0"));
  return v > 0 && v <= 1_000_000_000_00 ? v : null;
}
/** Like parseAmount, but zero is allowed (limits, cash counts). */
export const parseAmountOrZero = (s: string): Paise | null =>
  /^0+(\.0{1,2})?$/.test(s.trim()) ? 0 : parseAmount(s);

/** "33.3" percent of an amount, to the nearest paisa. Null unless it is between 0 and 100. */
export function percentOf(s: string, amount: Paise): Paise | null {
  const t = s.replace(/[%\s]/g, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t) || Number(t) > 100) return null;
  return Math.round((amount * Math.round(Number(t) * 100)) / 10000);
}

export function fmt(p: Paise, currency = "INR"): string {
  const whole = p % 100 === 0;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency", currency,
      minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
    }).format(p / 100);
  } catch {
    return `${currency} ${(p / 100).toFixed(2)}`;
  }
}
export const toInput = (p: Paise) => (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

// ---------- dates (plain calendar dates in the user's own time zone) ----------
const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (d: Date): ISODate => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthOf = (d: ISODate): Month => d.slice(0, 7);
const utc = (d: ISODate) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const addDays = (d: ISODate, n: number): ISODate => new Date(utc(d) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a: ISODate, b: ISODate) => Math.round((utc(b) - utc(a)) / 864e5);
export const daysInMonth = (m: Month) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
export const monthStart = (m: Month): ISODate => `${m}-01`;
export const monthEnd = (m: Month): ISODate => `${m}-${pad(daysInMonth(m))}`;
export function addMonths(m: Month, n: number): Month {
  const i = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + n;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
}
export function sameDayNextMonth(d: ISODate): ISODate {
  const m = addMonths(monthOf(d), 1);
  return `${m}-${pad(Math.min(+d.slice(8, 10), daysInMonth(m)))}`;
}
/** Monday of the week containing d. */
export const weekStart = (d: ISODate): ISODate => addDays(d, -((new Date(utc(d)).getUTCDay() + 6) % 7));
export function isValidDate(d: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(utc(d)) && addDays(d, 0) === d;
}
const show = (d: ISODate, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "UTC" }).format(utc(d));
export const fmtDay = (d: ISODate) => show(d, { day: "numeric", month: "short" });
export const fmtDate = (d: ISODate) => show(d, { day: "numeric", month: "short", year: "numeric" });
export const fmtMonthShort = (m: Month) => show(monthStart(m), { month: "short", year: "numeric" });
export const fmtMonth = (m: Month) => show(monthStart(m), { month: "long", year: "numeric" });

// ---------- ids ----------
/** The same inputs always give the same id, so a repeat upload or second device cannot add a second row. */
export function stableId(...parts: string[]): string {
  const s = parts.join("\u0001");
  let hex = "";
  for (let seed = 1; seed <= 4; seed++) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    hex += (h1 >>> 0).toString(16).padStart(8, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export const newRow = (user_id: string, id: string = crypto.randomUUID()): Row =>
  ({ id, user_id, created_at: new Date().toISOString() });

// ---------- applying changes ----------
export function applyOps(data: Data, ops: Op[]): Data {
  const next = { ...data } as Record<string, Row[]>;
  for (const op of ops) {
    const map = new Map(next[op.table].map((r) => [r.id, r]));
    if (op.type === "delete") op.ids.forEach((id) => map.delete(id));
    else (op.rows as Row[]).forEach((r) => map.set(r.id, r));
    next[op.table] = [...map.values()];
  }
  return next as unknown as Data;
}
