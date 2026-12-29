import type { Account, Alert, Bill, Budget, Category, Data, ISODate, Month, Op, Paise, Tx } from "./types";
import { addDays, addMonths, daysBetween, localDate, monthEnd, monthOf, monthStart, newRow, sameDayNextMonth, stableId } from "./util";

/**
 * The one place that decides what a transaction does to spending.
 * Positive adds to spending, negative reduces it, zero leaves it alone.
 */
export function spendOf(t: Tx): Paise {
  if (t.held || t.status !== "settled" || t.currency !== "INR") return 0;
  const amount = t.my_share ?? t.amount;
  if (t.kind === "expense" || t.kind === "emi") return amount;
  if (t.kind === "refund") return -amount;
  return 0; // card bills, transfers, withdrawals, savings, income
}

/** The account to suggest for a new record: the one the user last paid from by hand, or else the first they added. */
export function usualAccount(d: Data): string {
  const own = d.accounts.filter((a) => a.kind !== "cash").sort((a, b) => a.created_at.localeCompare(b.created_at));
  const ids = new Set(own.map((a) => a.id));
  let last: Tx | null = null;
  for (const t of d.transactions)
    if (t.source === "manual" && (t.kind === "expense" || t.kind === "emi") && ids.has(t.account_id) && (!last || t.created_at > last.created_at)) last = t;
  return last?.account_id ?? own[0]?.id ?? d.accounts[0].id;
}

/**
 * A refund on a shared cost gives back only the user's part of it, in proportion.
 * Returns the refunds whose part is out of date, for example after the purchase's share was edited.
 */
export function refundShares(d: Data): Tx[] {
  const byId = new Map(d.transactions.map((t) => [t.id, t])), before = new Map<string, Paise>(), out: Tx[] = [];
  const refunds = d.transactions.filter((t) => t.kind === "refund")
    .sort((a, b) => (a.date + a.created_at + a.id).localeCompare(b.date + b.created_at + b.id));
  for (const r of refunds) {
    const p = r.refund_of ? byId.get(r.refund_of) : undefined;
    let share: Paise | null = null;
    if (p && p.my_share !== null) {
      // Measured on the running total, so several part refunds add up to exactly the user's share.
      const from = before.get(p.id) ?? 0, to = Math.min(from + r.amount, p.amount);
      const part = (x: Paise) => Math.round((x / p.amount) * p.my_share!);
      share = part(to) - part(from);
      if (!r.held && r.status === "settled") before.set(p.id, to);
    }
    if (share !== r.my_share) out.push({ ...r, my_share: share });
  }
  return out;
}

/** People who only type their records are asked to catch up after a week. Statement users see how far their statements reach instead. */
export function catchUpSince(d: Data, today: ISODate, answered: ISODate | null): ISODate | null {
  if (d.imports.some((i) => i.source === "statement")) return null;
  const joined = d.settings[0]?.onboarded_at;
  const last = d.transactions.map((t) => t.date).sort().at(-1) ?? (joined ? localDate(new Date(joined)) : null);
  if (!last || daysBetween(last, today) < 7 || (answered && daysBetween(answered, today) < 7)) return null;
  return last;
}

export const spentIn = (txs: Tx[], from: ISODate, to: ISODate) =>
  txs.reduce((s, t) => (t.date >= from && t.date <= to ? s + spendOf(t) : s), 0);

export interface CategoryLine {
  category: Category;
  budget: Budget | null;
  spent: Paise;
  limit: Paise;
  left: Paise; // negative when over
  billsDue: Paise;
  safe: Paise; // left once this month's known bills are paid
}
export interface MonthSummary {
  month: Month;
  lines: CategoryLine[];
  uncategorized: Paise;
  spent: Paise;
  limit: Paise;
  originalLimit: Paise;
  left: Paise;
  billsDue: Paise;
  safe: Paise;
}
export function monthSummary(d: Data, month: Month): MonthSummary {
  const byCat = new Map<string | null, Paise>();
  for (const t of d.transactions)
    if (monthOf(t.date) === month) byCat.set(t.category_id, (byCat.get(t.category_id) ?? 0) + spendOf(t));
  const bills = d.bills.filter((b) => b.status === "upcoming" && b.due <= monthEnd(month) && monthOf(b.due) >= addMonths(month, -1));
  const known = new Set(d.categories.map((c) => c.id));
  const lines = d.categories.map((category): CategoryLine => {
    const budget = d.budgets.find((b) => b.month === month && b.category_id === category.id) ?? null;
    const spent = byCat.get(category.id) ?? 0;
    const limit = budget?.current_amount ?? 0;
    const billsDue = bills.filter((b) => b.category_id === category.id).reduce((s, b) => s + b.amount, 0);
    return { category, budget, spent, limit, left: limit - spent, billsDue, safe: limit - spent - billsDue };
  });
  let uncategorized = 0;
  for (const [k, v] of byCat) if (k === null || !known.has(k)) uncategorized += v;
  const sum = (f: (l: CategoryLine) => number) => lines.reduce((s, l) => s + f(l), 0);
  const spent = sum((l) => l.spent) + uncategorized;
  const limit = sum((l) => l.limit);
  const billsDue = bills.reduce((s, b) => s + b.amount, 0);
  const plan = d.month_plans.find((p) => p.month === month);
  return {
    month, lines, uncategorized, spent, limit, billsDue,
    originalLimit: plan?.original_total ?? sum((l) => l.budget?.original_amount ?? 0),
    left: limit - spent, safe: limit - spent - billsDue,
  };
}

/** Last counted cash, plus everything that moved cash since. */
export function cashInHand(d: Data): Paise {
  const count = [...d.cash_counts].sort((a, b) => (a.date + a.created_at < b.date + b.created_at ? 1 : -1))[0];
  const cashIds = new Set(d.accounts.filter((a) => a.kind === "cash").map((a) => a.id));
  let cash = count?.amount ?? 0;
  for (const t of d.transactions) {
    if (t.held || t.status !== "settled" || t.currency !== "INR") continue;
    // Money that moved before the user counted their cash is already in the count.
    if (count && (t.date < count.date || (t.date === count.date && t.created_at <= count.created_at))) continue;
    if (cashIds.has(t.account_id)) cash += t.direction === "in" ? t.amount : -t.amount;
    else if (t.kind === "withdrawal") cash += t.amount;
  }
  return cash;
}

// ---------- coverage ----------
export interface Coverage {
  account: Account;
  from: ISODate | null;
  to: ISODate | null;
  gaps: { from: ISODate; to: ISODate }[];
  updated: string | null;
  byHand: boolean;
  stale: boolean;
}
export function coverage(d: Data, today: ISODate): Coverage[] {
  return d.accounts.map((account) => {
    const periods = d.imports
      .filter((i) => i.account_id === account.id && i.source === "statement")
      .sort((a, b) => (a.period_start < b.period_start ? -1 : 1));
    const txs = d.transactions.filter((t) => t.account_id === account.id);
    const updated = [...periods, ...txs].map((r) => r.created_at).sort().at(-1) ?? null;
    const gaps: Coverage["gaps"] = [];
    let to: ISODate | null = null;
    for (const p of periods) {
      if (to && p.period_start > addDays(to, 1)) gaps.push({ from: addDays(to, 1), to: addDays(p.period_start, -1) });
      if (!to || p.period_end > to) to = p.period_end;
    }
    const byHand = periods.length === 0;
    const dates = txs.map((t) => t.date).sort();
    const end = byHand ? dates.at(-1) ?? null : to;
    return {
      account, gaps, updated, byHand,
      from: byHand ? dates[0] ?? null : periods[0].period_start, to: end,
      stale: end !== null && daysBetween(end, today) > 7,
    };
  });
}

export type Verdict = "within" | "over" | "unknown" | "no_budget" | "in_progress";
/** Whether the month stayed within its original budget. Says so when records are too thin to tell. */
export function monthVerdict(d: Data, month: Month, today: ISODate): { verdict: Verdict; why: string } {
  const plan = d.month_plans.find((p) => p.month === month);
  if (!plan || plan.original_total === 0) return { verdict: "no_budget", why: "No budget was set for this month." };
  const s = monthSummary(d, month);
  if (today <= monthEnd(month)) return { verdict: "in_progress", why: "The month is still running." };
  if (reviewItems(d).some((r) => r.date.startsWith(month))) return { verdict: "unknown", why: "Some records still need your review." };
  // Missing records could only push spending higher, so an overspend is already certain.
  if (s.spent > plan.original_total) return { verdict: "over", why: "" };
  const cov = coverage(d, today).filter((c) => !c.byHand);
  const full = cov.length > 0 && cov.every((c) => c.from! <= monthStart(month) && c.to! >= monthEnd(month)
    && !c.gaps.some((g) => g.from <= monthEnd(month) && g.to >= monthStart(month)));
  const handOnly = d.accounts.some((a) => a.kind !== "cash" && d.transactions.some((t) => t.account_id === a.id)
    && !cov.some((c) => c.account.id === a.id));
  if (!plan.complete_at && (!full || handOnly)) return { verdict: "unknown", why: "Upload full statements for the month, or confirm that every expense is in." };
  return { verdict: "within", why: "" };
}

// ---------- review ----------
export type ReviewItem =
  | { type: "match"; id: string; date: ISODate }
  | { type: "tx"; id: string; date: ISODate };
export function reviewItems(d: Data): ReviewItem[] {
  return [
    ...d.matches.filter((m) => m.status === "open").map((m) => ({ type: "match" as const, id: m.id, date: m.candidate.date })),
    ...d.transactions.filter((t) => t.review).map((t) => ({ type: "tx" as const, id: t.id, date: t.date })),
  ].sort((a, b) => (a.date < b.date ? 1 : -1));
}

// ---------- merchants ----------
const NOISE = new Set(["pvt", "ltd", "limited", "private", "india", "pay", "payments", "payment", "the", "com", "www", "online", "services", "bill", "technologies", "upi"]);
export const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 2 && !NOISE.has(w));
export function similarMerchant(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  return x.some((w) => y.some((v) => w === v || (w.length > 4 && v.startsWith(w)) || (v.length > 4 && w.startsWith(v))));
}

// ---------- automatic follow-ups ----------
export const alertsPaused = (until: string | null, muted: boolean, now: Date) => muted || (!!until && until > now.toISOString());

/** Alerts that the current month now calls for and that have not been raised yet. */
export function dueAlerts(d: Data, now: Date): Alert[] {
  const s = d.settings[0];
  if (!s || alertsPaused(s.snooze_until, s.mute_all, now)) return [];
  const today = localDate(now), month = monthOf(today);
  const asOf = d.transactions.map((t) => t.date).filter((x) => x <= today).sort().at(-1) ?? today;
  const out: Alert[] = [];
  const check = (category_id: string | null, spent: Paise, limit: Paise, levels: readonly Alert["threshold"][]) => {
    const reached = levels.filter((t) => (t === 100 ? spent > limit : spent * 100 >= limit * t));
    const sent = new Set(d.alerts.filter((a) => a.month === month && a.category_id === category_id).map((a) => a.threshold));
    const top = reached.at(-1);
    for (const threshold of reached) {
      if (sent.has(threshold)) continue;
      out.push({
        ...newRow(s.user_id, stableId(s.user_id, "alert", month, category_id ?? "month", String(threshold))),
        month, category_id, threshold, spent, limit_amount: limit, data_as_of: asOf,
        superseded: threshold !== top || [...sent].some((x) => x > threshold),
        read_at: null, acted_at: null, emailed_at: null, dismissed_at: null,
      });
    }
  };
  const sum = monthSummary(d, month);
  for (const l of sum.lines)
    if (l.budget && l.limit > 0 && !alertsPaused(l.category.snooze_until, l.category.muted, now)) check(l.category.id, l.spent, l.limit, [70, 90, 100]);
  // Spending in categories without a limit can take the whole month over while no single category is.
  if (sum.limit > 0 && sum.lines.filter((l) => l.limit > 0).length + sum.lines.filter((l) => l.limit <= 0 && l.spent > 0).length + (sum.uncategorized > 0 ? 1 : 0) > 1) check(null, sum.spent, sum.limit, [90, 100]);
  return out;
}

function billFor(d: Data, t: Tx, taken: Set<string>): Bill | undefined {
  if (t.held || t.status !== "settled" || t.direction !== "out" || t.currency !== "INR") return;
  if (!["expense", "emi", "card_bill"].includes(t.kind)) return;
  return d.bills.find((b) => b.status === "upcoming" && !taken.has(b.id)
    && similarMerchant(b.name, `${t.merchant} ${t.note}`)
    && Math.abs(b.amount - t.amount) <= b.amount * 0.15
    && Math.abs(daysBetween(b.due, t.date)) <= 10);
}
export function nextBill(b: Bill): Bill | null {
  if (!b.monthly) return null;
  const due = sameDayNextMonth(b.due);
  return { ...b, ...newRow(b.user_id, stableId(b.user_id, "bill", b.id, due)), due, status: "upcoming", transaction_id: null, source_key: null };
}

/** New month plan, refund shares and bill matching. Runs after every change. */
export function followUps(d: Data, now: Date): Op[] {
  const s = d.settings[0];
  if (!s) return [];
  const uid = s.user_id, month = monthOf(localDate(now));
  const ops: Op[] = [];

  if (!d.month_plans.some((p) => p.month === month)) {
    const last = d.month_plans.filter((p) => p.month < month).sort((a, b) => (a.month < b.month ? 1 : -1))[0];
    if (last) {
      const active = new Set(d.categories.filter((c) => !c.archived).map((c) => c.id));
      const rows = d.budgets.filter((b) => b.month === last.month && b.current_amount > 0 && active.has(b.category_id)).map((b): Budget => ({
        ...newRow(uid, stableId(uid, "budget", month, b.category_id)), month, category_id: b.category_id,
        original_amount: b.current_amount, current_amount: b.current_amount,
      }));
      ops.push({ table: "budgets", type: "upsert", rows });
      ops.push({ table: "month_plans", type: "upsert", rows: [{
        ...newRow(uid, stableId(uid, "plan", month)), month, copied: true, confirmed_at: null, complete_at: null,
        original_total: rows.reduce((a, b) => a + b.original_amount, 0),
      }] });
    }
  }

  const shares = refundShares(d);
  if (shares.length) ops.push({ table: "transactions", type: "upsert", rows: shares });

  const used = new Set(d.bills.map((b) => b.transaction_id).filter(Boolean));
  const taken = new Set<string>();
  const billRows: Bill[] = [];
  const live = new Map(d.transactions.map((t) => [t.id, t]));
  for (const b of d.bills) {
    const t = b.transaction_id ? live.get(b.transaction_id) : undefined;
    // The payment was deleted, failed or put on hold, so the bill is due again.
    if (b.status === "paid" && b.transaction_id && (!t || t.held || t.status !== "settled"))
      billRows.push({ ...b, status: "upcoming", transaction_id: null });
  }
  if (d.bills.some((b) => b.status === "upcoming"))
    for (const t of d.transactions) {
      if (used.has(t.id)) continue;
      const b = billFor(d, t, taken);
      if (!b) continue;
      taken.add(b.id);
      billRows.push({ ...b, status: "paid", transaction_id: t.id });
      const n = nextBill(b);
      if (n && !d.bills.some((x) => x.id === n.id)) billRows.push(n);
    }
  if (billRows.length) ops.push({ table: "bills", type: "upsert", rows: billRows });
  return ops;
}
