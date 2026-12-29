import type { Data, Match, Op, Source, Tx } from "./types";
import { similarMerchant } from "./engine";
import { daysBetween, newRow, stableId } from "./util";

export type Verdict = "new" | "duplicate" | "merge" | "possible" | "amount";
export interface Planned { tx: Tx; verdict: Verdict; existing: Tx | null }

const sameRef = (a: Tx, b: Tx) => !!a.ref && !!b.ref && a.ref.replace(/^0+/, "") === b.ref.replace(/^0+/, "");

/** The far side of a transfer, added from the other account's statement and not yet seen in its own. */
const awaiting = (t: Tx) => t.kind === "transfer" && !!t.pair_id && t.seen_in.length === 0;

/** Compares incoming records with what is already saved, so one payment is counted once. */
export function plan(d: Data, incoming: Tx[]): Planned[] {
  const kind = new Map(d.accounts.map((a) => [a.id, a.kind]));
  const keys = new Set([...d.transactions.flatMap((t) => t.source_keys), ...d.matches.flatMap((m) => m.candidate.source_keys)]);
  const ids = new Set(d.transactions.map((t) => t.id));
  const claimed = new Set<string>();
  const byDate = new Map<string, Tx[]>();
  for (const t of d.transactions) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t]);

  return incoming.map((tx): Planned => {
    if (ids.has(tx.id) || tx.source_keys.some((k) => keys.has(k))) return { tx, verdict: "duplicate", existing: d.transactions.find((t) => t.source_keys.some((k) => tx.source_keys.includes(k))) ?? null };
    const near: Tx[] = [];
    for (const [date, list] of byDate) if (Math.abs(daysBetween(date, tx.date)) <= 3) near.push(...list);
    const pool = near.filter((t) => !claimed.has(t.id) && t.direction === tx.direction && t.currency === tx.currency
      // Two rows of one bank's statement are always two payments, however alike they look.
      && !(tx.source === "statement" && t.seen_in.includes("statement") && t.account_id === tx.account_id)
      && !(tx.source === "email" && t.source === "email" && !sameRef(t, tx) && tx.ref && t.ref)
      && (kind.get(t.account_id) === "cash") === (kind.get(tx.account_id) === "cash")
      && t.status !== "failed" && tx.status !== "failed");
    const hit = (verdict: Verdict, existing: Tx): Planned => { claimed.add(existing.id); return { tx, verdict, existing }; };

    const ref = pool.find((t) => sameRef(t, tx));
    if (ref) return hit(ref.amount === tx.amount ? "merge" : "amount", ref);

    const gap = (t: Tx) => Math.abs(daysBetween(t.date, tx.date));
    const equal = pool.filter((t) => t.amount === tx.amount && gap(t) <= 1 && !(t.ref && tx.ref && t.source === "statement" && !awaiting(t)));
    const alike = (t: Tx) => similarMerchant(t.merchant, tx.merchant) || (t.kind === "withdrawal" && tx.kind === "withdrawal") || awaiting(t);
    // Two bank alerts without matching references may be two real payments, so the user decides.
    const sure = equal.filter((t) => t.account_id === tx.account_id && alike(t) && (t.source !== "email" || tx.source !== "email" || t.held || tx.held)).sort((a, b) => gap(a) - gap(b))[0];
    if (sure) return hit("merge", sure);
    const maybe = equal.find((t) => t.account_id === tx.account_id || alike(t));
    if (maybe) return hit("possible", maybe);
    const off = pool.find((t) => t.account_id === tx.account_id && t.date === tx.date && alike(t)
      && Math.abs(t.amount - tx.amount) <= Math.max(t.amount, tx.amount) * 0.1);
    if (off) return hit("amount", off);
    return { tx, verdict: "new", existing: null };
  });
}

const union = <T,>(a: T[], b: T[]) => [...new Set([...a, ...b])];
/** Keep what the user already has; add what the second source knows. */
export const mergeTx = (t: Tx, incoming: Tx): Tx => ({
  ...t,
  // An unconfirmed email guess gives way to the bank's own record.
  ...(t.held && !incoming.held ? { held: false, review: incoming.review, kind: incoming.kind, status: incoming.status } : {}),
  ...(t.status === "pending" && incoming.status === "settled" ? { status: "settled" as const } : {}),
  category_id: t.category_id ?? incoming.category_id,
  review: t.review === "category" && (t.category_id ?? incoming.category_id) ? null : (t.held && !incoming.held ? incoming.review : t.review),
  ref: t.ref ?? incoming.ref,
  time: t.time ?? incoming.time,
  note: t.note || incoming.note,
  seen_in: union<Source>(t.seen_in, incoming.seen_in),
  source_keys: union(t.source_keys, incoming.source_keys),
});

export function toOps(d: Data, planned: Planned[]): Op[] {
  const txs: Tx[] = [], matches: Match[] = [];
  for (const p of planned) {
    if (p.verdict === "new") txs.push(p.tx);
    else if (p.verdict === "merge") txs.push(mergeTx(p.existing!, p.tx));
    else if (p.verdict === "possible" || p.verdict === "amount")
      matches.push({ ...newRow(p.tx.user_id, stableId(p.tx.id, "match")), transaction_id: p.existing!.id, candidate: p.tx, reason: p.verdict, status: "open" });
  }
  const linked = linkRefunds(d, pairTransfers(d, txs));
  return [
    ...(linked.length ? [{ table: "transactions", type: "upsert", rows: linked } as Op] : []),
    ...(matches.length ? [{ table: "matches", type: "upsert", rows: matches } as Op] : []),
  ];
}

/** Money leaving one of the user's accounts and arriving in another. */
function pairTransfers(d: Data, txs: Tx[]): Tx[] {
  const cash = new Set(d.accounts.filter((a) => a.kind === "cash").map((a) => a.id));
  const map = new Map(txs.map((t) => [t.id, t]));
  const pool = [...d.transactions.filter((t) => !map.has(t.id)), ...txs];
  const used = new Set<string>();
  const ok = (t: Tx) => !used.has(t.id) && !t.pair_id && !cash.has(t.account_id) && t.status === "settled" && t.currency === "INR";
  for (const t of txs) {
    if (!ok(t) || !["expense", "income", "card_bill"].includes(t.kind)) continue;
    const o = pool.find((x) => x.id !== t.id && ok(x) && x.account_id !== t.account_id && x.direction !== t.direction
      && ["expense", "income", "card_bill"].includes(x.kind) && x.amount === t.amount && Math.abs(daysBetween(x.date, t.date)) <= 2);
    if (!o) continue;
    used.add(t.id); used.add(o.id);
    const certain = sameRef(t, o);
    for (const [a, b] of [[t, o], [o, t]])
      map.set(a.id, certain
        ? { ...a, kind: "transfer", category_id: null, review: null, held: false, pair_id: b.id }
        : { ...a, pair_id: b.id, review: a.direction === "out" ? "transfer" : a.review });
  }
  return [...map.values()];
}

export function refundCandidates(d: Data, refund: Tx): Tx[] {
  return d.transactions
    .filter((t) => t.kind === "expense" && t.status === "settled" && !t.held && t.currency === refund.currency && t.date <= refund.date
      && daysBetween(t.date, refund.date) <= 120 && refundedSoFar(d, t.id, refund.id) + refund.amount <= t.amount)
    .sort((a, b) => Number(similarMerchant(b.merchant, refund.merchant)) - Number(similarMerchant(a.merchant, refund.merchant))
      || Number(b.amount === refund.amount) - Number(a.amount === refund.amount) || (a.date < b.date ? 1 : -1));
}
export const refundedSoFar = (d: Data, purchaseId: string, except?: string) =>
  d.transactions.filter((t) => t.refund_of === purchaseId && t.id !== except && !t.held && t.status === "settled").reduce((s, t) => s + t.amount, 0);

/** Links a refund on its own only when one purchase fits exactly. Otherwise it waits for the user. */
function linkRefunds(d: Data, txs: Tx[]): Tx[] {
  const all: Data = { ...d, transactions: [...d.transactions.filter((t) => !txs.some((x) => x.id === t.id)), ...txs] };
  const linked = new Set<string>();
  return txs.map((t) => {
    if (t.kind !== "refund" || !t.held || t.status !== "settled") return t;
    const fits = refundCandidates(all, t).filter((p) => p.amount === t.amount && similarMerchant(p.merchant, t.merchant) && !linked.has(p.id));
    if (fits.length !== 1) return t;
    linked.add(fits[0].id);
    return { ...t, held: false, review: null, refund_of: fits[0].id, category_id: fits[0].category_id };
  });
}
