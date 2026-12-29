import type { Category, Data, ISODate, Month, Paise, Tx } from "./types";
import { DEFAULT_CATEGORIES } from "./classify";
import { spendOf } from "./engine";
import { addDays, addMonths, daysBetween, monthEnd, monthOf, monthStart, weekStart } from "./util";

export type Unit = "month" | "week";
/** A whole month, or one day in it. */
export interface Period { month: Month; day: ISODate | null }

/** Days that have at least one record. Nothing else can be chosen in the calendar. */
export const daysWithRecords = (d: Data, today: ISODate) => new Set(d.transactions.map((t) => t.date).filter((x) => x <= today));
export const monthsWithRecords = (d: Data, today: ISODate) =>
  new Set([...[...daysWithRecords(d, today)].map(monthOf), ...d.month_plans.map((p) => p.month).filter((m) => m <= monthOf(today))]);

/** The dates a view covers, and the period just before it. */
export function rangeOf(d: Data, p: Period, unit: Unit, today: ISODate): { from: ISODate; to: ISODate; prevFrom: ISODate; prevTo: ISODate } {
  if (unit === "month") {
    const before = addMonths(p.month, -1);
    return { from: monthStart(p.month), to: monthEnd(p.month), prevFrom: monthStart(before), prevTo: monthEnd(before) };
  }
  // A week is found from the chosen day, or else the latest day of that month with a record.
  const last = p.month === monthOf(today) ? today : [...daysWithRecords(d, today)].filter((x) => monthOf(x) === p.month).sort().at(-1);
  const from = weekStart(p.day ?? last ?? monthEnd(p.month));
  return { from, to: addDays(from, 6), prevFrom: addDays(from, -7), prevTo: addDays(from, -1) };
}

export const incomeOf = (t: Tx): Paise => (t.kind === "income" && !t.held && t.status === "settled" && t.currency === "INR" ? t.amount : 0);

/** Running total for each day. Stops at `until`, so the future is not drawn as a flat line. */
export function runningTotal(d: Data, from: ISODate, to: ISODate, until: ISODate, value: (t: Tx) => Paise): Paise[] {
  const end = to < until ? to : until;
  if (end < from) return [];
  const out = new Array<Paise>(daysBetween(from, end) + 1).fill(0);
  for (const t of d.transactions) if (t.date >= from && t.date <= end) out[daysBetween(from, t.date)] += value(t);
  for (let i = 1; i < out.length; i++) out[i] += out[i - 1];
  return out;
}

/** Built-in categories first, in the same order for everyone. */
const rank = (c: Category) => { const i = DEFAULT_CATEGORIES.findIndex((x) => x.key === c.key); return i < 0 ? DEFAULT_CATEGORIES.length : i; };

export interface Slice { key: string; name: string; amount: Paise; slot: number } // slot 1-8, or 0 for grey
/** Spending by category, at most eight coloured slices. A category keeps its colour whenever it is free. */
export function split(d: Data, from: ISODate, to: ISODate): { slices: Slice[]; total: Paise } {
  const sums = new Map<string | null, Paise>();
  const known = new Map<string, Category>(d.categories.map((c) => [c.id, c]));
  for (const t of d.transactions) if (t.date >= from && t.date <= to) {
    const k = t.category_id && known.has(t.category_id) ? t.category_id : null;
    sums.set(k, (sums.get(k) ?? 0) + spendOf(t));
  }
  const cats = [...sums].filter(([k, v]) => k && v > 0).sort((a, b) => b[1] - a[1]) as [string, Paise][];
  const order = [...d.categories].sort((a, b) => rank(a) - rank(b) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).map((c) => c.id);
  const top = cats.slice(0, 8).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  const free = new Set([1, 2, 3, 4, 5, 6, 7, 8]);
  const slices: Slice[] = top.map(([key, amount]) => {
    let slot = (order.indexOf(key) % 8) + 1;
    while (!free.has(slot)) slot = (slot % 8) + 1;
    free.delete(slot);
    return { key, name: known.get(key)!.name, amount, slot };
  });
  const small = cats.slice(8), rest = small.reduce((s, [, v]) => s + v, 0), none = sums.get(null) ?? 0;
  if (rest > 0) slices.push({ key: "rest", name: small.length === 1 ? known.get(small[0][0])!.name : "Smaller categories", amount: rest, slot: 0 });
  if (none > 0) slices.push({ key: "none", name: "Uncategorized", amount: none, slot: 0 });
  return { slices, total: slices.reduce((s, x) => s + x.amount, 0) };
}
