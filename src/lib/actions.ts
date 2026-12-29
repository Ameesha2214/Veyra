import type { Account, Bill, Budget, Category, Data, ISODate, Kind, Match, Month, Op, Paise, Suggestion, Tx } from "./types";
import { DEFAULT_CATEGORIES, classifyNarration } from "./classify";
import { mergeTx, type Planned, toOps } from "./reconcile";
import { nextBill, words } from "./engine";
import type { Statement, StatementRow } from "./hdfc";
import { localDate, monthOf, newRow, stableId } from "./util";

const up = <T,>(table: string, rows: T[]) => ({ table, type: "upsert", rows }) as unknown as Op;
const del = (table: string, ids: string[]) => ({ table, type: "delete", ids }) as unknown as Op;

export function starterOps(uid: string): Op[] {
  return [
    up("settings", [{
      ...newRow(uid, stableId(uid, "settings")), onboarded_at: null, methods: [], mute_all: false, snooze_until: null,
      browser_alerts: false, email_alerts: false, email_capture: false, gmail_synced_at: null,
    }]),
    up("accounts", [
      { ...newRow(uid, stableId(uid, "cash")), name: "Cash", kind: "cash", last4: null, balance: null, balance_on: null },
      { ...newRow(uid, stableId(uid, "bank")), name: "Bank account", kind: "bank", last4: null, balance: null, balance_on: null },
    ]),
    up("categories", DEFAULT_CATEGORIES.map((c) => ({
      ...newRow(uid, stableId(uid, "category", c.key)), key: c.key, name: c.name, is_planned: !!c.planned,
      is_everyday: c.everyday !== false, muted: false, snooze_until: null, archived: false,
    }))),
  ];
}

export const directionOf = (kind: Kind): "in" | "out" => (kind === "refund" || kind === "income" ? "in" : "out");
export function blankTx(uid: string, t: Partial<Tx> & Pick<Tx, "account_id" | "date" | "amount" | "kind" | "merchant">): Tx {
  return {
    ...newRow(uid), time: null, currency: "INR", direction: directionOf(t.kind), status: "settled", category_id: null,
    previous_category_id: null, note: "", source: "manual", seen_in: [t.source ?? "manual"], source_keys: [], ref: null,
    my_share: null, refund_of: null, pair_id: null, held: false, review: null, ...t,
  };
}

/** Warnings count as acted on when the user changes something in that category within 48 hours. */
export function acted(d: Data, categoryIds: (string | null)[], now = new Date()): Op[] {
  const rows = d.alerts.filter((a) => !a.acted_at && categoryIds.includes(a.category_id) && now.getTime() - Date.parse(a.created_at) <= 48 * 36e5);
  return rows.length ? [up("alerts", rows.map((a) => ({ ...a, acted_at: now.toISOString() })))] : [];
}

// ---------- budgets ----------
/** The first plan of a month is the original. Later edits only change the updated limit. */
export function saveBudget(d: Data, uid: string, month: Month, limits: Record<string, Paise>, now: Date): Op[] {
  const plan = d.month_plans.find((p) => p.month === month);
  const today = localDate(now);
  // Limits copied from last month become the original once the user settles them in the first week.
  const setsOriginal = !plan || (plan.copied && !plan.confirmed_at && monthOf(today) === month && +today.slice(8) <= 7);
  const rows: Budget[] = [];
  for (const [category_id, amount] of Object.entries(limits)) {
    const b = d.budgets.find((x) => x.month === month && x.category_id === category_id);
    if (!b && amount === 0) continue;
    rows.push({
      ...(b ?? newRow(uid, stableId(uid, "budget", month, category_id))), month, category_id,
      current_amount: amount, original_amount: setsOriginal ? amount : b?.original_amount ?? 0,
    });
  }
  const others = d.budgets.filter((b) => b.month === month && !(b.category_id in limits));
  const total = [...rows, ...others].reduce((s, b) => s + b.original_amount, 0);
  const changed = rows.filter((r) => d.budgets.find((b) => b.id === r.id)?.current_amount !== r.current_amount).map((r) => r.category_id);
  return [
    up("budgets", rows),
    up("month_plans", [{
      ...(plan ?? { ...newRow(uid, stableId(uid, "plan", month)), month, copied: false, complete_at: null }),
      original_total: setsOriginal ? total : plan!.original_total, confirmed_at: plan?.confirmed_at ?? now.toISOString(),
    }]),
    ...acted(d, changed, now),
  ];
}

export function addCategory(uid: string, name: string): { ops: Op[]; id: string } {
  const c: Category = { ...newRow(uid), key: null, name, is_planned: false, is_everyday: true, muted: false, snooze_until: null, archived: false };
  return { ops: [up("categories", [c])], id: c.id };
}

// ---------- transactions ----------
export const saveTx = (d: Data, t: Tx): Op[] => {
  const old = d.transactions.find((x) => x.id === t.id);
  return [up("transactions", [t]), ...acted(d, [t.category_id, old?.category_id ?? null].filter(Boolean))];
};

export function deleteTxs(d: Data, ids: string[]): Op[] {
  const gone = new Set(ids);
  const loose = d.transactions.filter((t) => !gone.has(t.id) && ((t.refund_of && gone.has(t.refund_of)) || (t.pair_id && gone.has(t.pair_id))))
    .map((t) => ({
      ...t, pair_id: t.pair_id && gone.has(t.pair_id) ? null : t.pair_id,
      review: t.review === "transfer" ? null : t.review,
      ...(t.refund_of && gone.has(t.refund_of) ? { refund_of: null, held: true, review: "refund" } : {}),
    }));
  const matches = d.matches.filter((m) => gone.has(m.transaction_id)).map((m) => m.id);
  return [
    ...(loose.length ? [up("transactions", loose)] : []),
    ...(matches.length ? [del("matches", matches)] : []),
    del("transactions", ids),
    ...acted(d, d.transactions.filter((t) => gone.has(t.id)).map((t) => t.category_id)),
  ];
}

/** Changes a category. With remember, the same merchant goes there from now on, including anything still unplaced. */
export function setCategory(d: Data, uid: string, t: Tx, category_id: string | null, remember: boolean): Op[] {
  const move = (x: Tx): Tx => ({ ...x, category_id, previous_category_id: x.category_id, review: x.review === "category" ? null : x.review });
  const rows = [move(t)];
  const ops: Op[] = [];
  const pattern = words(t.merchant).join(" ");
  if (remember && category_id && pattern) {
    const w = pattern.split(" ");
    rows.push(...d.transactions.filter((x) => x.id !== t.id && x.review === "category" && w.every((p) => words(x.merchant).includes(p))).map(move));
    ops.push(up("rules", [{ ...newRow(uid, stableId(uid, "rule", pattern)), pattern, category_id }]));
  }
  // Refunds follow the purchase they belong to.
  const moved = new Set(rows.map((r) => r.id));
  rows.push(...d.transactions.filter((x) => x.refund_of && moved.has(x.refund_of) && !moved.has(x.id)).map((x) => ({ ...x, category_id })));
  return [up("transactions", rows), ...ops, ...acted(d, [t.category_id, category_id])];
}

export function confirmRefund(d: Data, refund: Tx, purchase: Tx | null): Op[] {
  return [up("transactions", [{ ...refund, kind: "refund", direction: "in", held: false, review: null, status: "settled", refund_of: purchase?.id ?? null, category_id: purchase?.category_id ?? refund.category_id }])];
}
export function answerTransfer(d: Data, t: Tx, yes: boolean): Op[] {
  const pair = d.transactions.find((x) => x.id === t.pair_id);
  return [up("transactions", [t, pair].filter((x): x is Tx => !!x).map((x) => yes
    ? { ...x, kind: "transfer" as const, category_id: null, held: false, review: null }
    : { ...x, pair_id: null, review: x.review === "transfer" ? (x.held ? "email" : x.kind === "expense" && !x.category_id ? "category" : null) : x.review }))];
}

export function resolveMatch(d: Data, m: Match, pick: "existing" | "incoming" | "both"): Op[] {
  const t = d.transactions.find((x) => x.id === m.transaction_id);
  const done = up("matches", [{ ...m, status: pick }]);
  if (!t) return [done];
  if (pick === "both") return [up("transactions", [m.candidate]), done];
  const merged = mergeTx(t, m.candidate);
  const share = merged.my_share !== null && merged.my_share > m.candidate.amount ? null : merged.my_share;
  return [up("transactions", [pick === "incoming" ? { ...merged, amount: m.candidate.amount, my_share: share, date: m.candidate.date } : merged]), done];
}

// ---------- statements ----------
export function statementTxs(d: Data, uid: string, s: Statement, account: Account): { row: StatementRow; tx: Tx }[] {
  const seen = new Map<string, number>();
  return s.rows.map((row) => {
    const base = [account.id, row.date, row.dir, row.amount, row.balance].join("|");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const key = `stmt:${base}|${n}`;
    const c = classifyNarration(d, row.narration, row.dir);
    return { row, tx: blankTx(uid, {
      ...newRow(uid, stableId(uid, key)), account_id: account.id, date: row.date, amount: row.amount, ...c, direction: row.dir,
      note: row.narration, source: "statement", source_keys: [key],
      ref: row.ref ?? row.narration.match(/\b\d{12}\b/)?.[0] ?? null,
    }) };
  });
}
export function importOps(d: Data, uid: string, s: Statement, account: Account, planned: Planned[], fileName: string): Op[] {
  const last = s.rows.at(-1)!;
  const newer = !account.balance_on || last.date >= account.balance_on;
  return [
    // The starter account takes the name of the bank its first statement came from.
    up("accounts", [{ ...account, name: account.name === "Bank account" ? "HDFC Bank" : account.name, last4: account.last4 ?? s.account_last4, ...(newer ? { balance: last.balance, balance_on: last.date } : {}) }]),
    ...toOps(d, planned),
    up("imports", [{
      ...newRow(uid, stableId(uid, "import", account.id, s.from, s.to)), account_id: account.id, source: "statement", file_name: fileName,
      period_start: s.from, period_end: s.to, rows_total: s.rows.length + s.broken.length, rows_added: planned.filter((p) => p.verdict === "new").length,
    }]),
  ];
}

// ---------- bills, cash, suggestions ----------
export function payBill(d: Data, b: Bill, t: Tx): Op[] {
  const n = nextBill(b);
  return [
    ...(d.transactions.some((x) => x.id === t.id) ? [] : [up("transactions", [t])]),
    up("bills", [{ ...b, status: "paid", transaction_id: t.id }, ...(n && !d.bills.some((x) => x.id === n.id) ? [n] : [])]),
  ];
}
export const countCash = (uid: string, date: ISODate, amount: Paise): Op[] => [up("cash_counts", [{ ...newRow(uid), date, amount }])];

export function acceptReallocation(d: Data, s: Suggestion, month: Month, now: Date): Op[] {
  const from = d.budgets.find((b) => b.month === month && b.category_id === s.from_category_id);
  const to = d.budgets.find((b) => b.month === month && b.category_id === s.to_category_id);
  if (!from || !to || !s.amount || from.current_amount < s.amount) return [];
  return [
    up("budgets", [{ ...from, current_amount: from.current_amount - s.amount }, { ...to, current_amount: to.current_amount + s.amount }]),
    up("suggestions", [{ ...s, status: "accepted" }]),
    ...acted(d, [s.to_category_id], now),
  ];
}
export { up as upsert, del as remove };
