import type { Account, Data, ISODate, Op, Paise, Tx } from "./types";
import { blankTx, deleteTxs, upsert } from "./actions";
import { cashInHand } from "./engine";
import { addDays, applyOps, daysBetween, newRow, stableId } from "./util";

// ---------- balances ----------
const counts = (t: Tx) => !t.held && t.status === "settled" && t.currency === "INR";

/** What moved in an account over some days. For a card this is how much more is owed. */
function moved(d: Data, a: Account, inRange: (date: ISODate) => boolean): Paise {
  const cards = d.accounts.filter((x) => x.kind === "card");
  let sum = 0;
  for (const t of d.transactions) {
    if (!counts(t) || !inRange(t.date)) continue;
    if (t.account_id === a.id) sum += (t.direction === "in" ? 1 : -1) * (a.kind === "card" ? -1 : 1) * t.amount;
    // A bill paid from the bank lowers what is owed on the card it names, or on the only card there is.
    else if (a.kind === "card" && t.kind === "card_bill" && !t.pair_id) {
      const named = cards.find((c) => c.last4 && t.note.includes(c.last4));
      if (named ? named.id === a.id : cards.length === 1) sum -= t.amount;
    }
  }
  return sum;
}
/**
 * The last balance the bank or the user gave, plus everything recorded after that day.
 * Null when no balance was ever given: transfers alone cannot tell what an account holds.
 */
export function accountBalance(d: Data, a: Account): Paise | null {
  if (a.kind === "cash") return cashInHand(d);
  if (a.balance === null || !a.balance_on) return null;
  return a.balance + moved(d, a, (x) => x > a.balance_on!);
}
/** The user tells us the balance now. Stored as of yesterday, so today's later records still move it. */
export function setBalance(d: Data, a: Account, amount: Paise, today: ISODate): Account {
  return { ...a, balance: amount - moved(d, a, (x) => x >= today), balance_on: addDays(today, -1) };
}
export function money(d: Data): { rows: { account: Account; balance: Paise | null }[]; total: Paise; unknown: number } {
  const rows = d.accounts.map((account) => ({ account, balance: accountBalance(d, account) }))
    .sort((x, y) => Number(x.account.kind === "cash") - Number(y.account.kind === "cash"));
  const own = rows.filter((r) => r.account.kind !== "card");
  return { rows, total: own.reduce((s, r) => s + (r.balance ?? 0), 0), unknown: own.filter((r) => r.balance === null).length };
}

// ---------- transfers between the user's own accounts ----------
const BANKS: [code: string, name: string, says: RegExp][] = [
  ["HDFC", "HDFC Bank", /hdfc/i], ["ICIC", "ICICI Bank", /icici/i], ["SBIN", "State Bank of India", /state bank|\bsbi\b/i], ["UTIB", "Axis Bank", /axis/i],
  ["KKBK", "Kotak Mahindra Bank", /kotak/i], ["PUNB", "Punjab National Bank", /punjab national|\bpnb\b/i], ["BARB", "Bank of Baroda", /baroda|\bbob\b/i],
  ["CNRB", "Canara Bank", /canara/i], ["IDFB", "IDFC FIRST Bank", /idfc/i], ["YESB", "Yes Bank", /yes bank/i], ["INDB", "IndusInd Bank", /indusind/i],
  ["UBIN", "Union Bank of India", /union bank/i], ["IDIB", "Indian Bank", /indian bank/i], ["FDRL", "Federal Bank", /federal/i], ["AUBL", "AU Small Finance Bank", /\bau (small|bank)/i],
  ["IBKL", "IDBI Bank", /idbi/i], ["BKID", "Bank of India", /^bank of india/i], ["SIBL", "South Indian Bank", /south indian/i],
];
function bankIn(narration: string) {
  const code = narration.toUpperCase().match(/(?:^|[^A-Z])([A-Z]{4})0[A-Z0-9]{6}(?![A-Z0-9])/)?.[1] ?? narration.toUpperCase().match(/-([A-Z]{4})-[X*]+\d{3,4}(?!\d)/)?.[1];
  return BANKS.find((b) => b[0] === code) ?? BANKS.find((b) => b[2].test(narration)) ?? null;
}
/** The bank an account's name points to, such as "My ICICI salary" -> "ICICI Bank". */
export const bankNamed = (name: string) => BANKS.find((b) => b[2].test(name))?.[1] ?? null;
const nameParts = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, " ").split(" ").filter((w) => w.length > 2);

/** Is this row money moving to or from the user's own account? Says which one, if it can. */
export function ownTransfer(accounts: Account[], self: Account, uid: string, narration: string, holder: string): { to: Account | null } | null {
  if (/^(ATW|NWD|EAW)-|CREDIT CARD|BILLPAY/i.test(narration)) return null;
  const others = accounts.filter((a) => a.id !== self.id && (a.kind === "bank" || a.kind === "wallet"));
  const digits = narration.match(/[X*]{2,}(\d{4})(?!\d)/i)?.[1];
  const byDigits = digits && others.find((a) => a.last4 === digits);
  if (byDigits) return { to: byDigits };
  const me = nameParts(holder), said = nameParts(narration);
  const mine = (me.length >= 2 && me.every((w) => said.includes(w))) || /\b(SELF|OWN A\/?C|OWN ACCOUNT)\b/i.test(narration);
  if (!mine) return null;
  const bank = bankIn(narration.replace(/^UPI-|^NEFT ?(CR|DR)?-|^IMPS-/i, "-"));
  if (!bank) return { to: null };
  const same = others.filter((a) => bank[2].test(a.name) && (!digits || !a.last4));
  if (same.length === 1) return { to: same[0] };
  if (same.length > 1 || bank[2].test(self.name)) return { to: null };
  return { to: { ...newRow(uid, stableId(uid, "own", bank[0], digits ?? "")), name: bank[1], kind: "bank", last4: digits ?? null, balance: null, balance_on: null } };
}

/** The other side of a transfer. Uses the record that account already has, or adds one. */
export function pairOps(d: Data, t: Tx, other: Account): Op[] {
  const from = d.accounts.find((a) => a.id === t.account_id)?.name ?? "another account";
  const direction = t.direction === "out" ? "in" as const : "out" as const;
  const there = d.transactions.find((x) => x.account_id === other.id && !x.pair_id && x.direction === direction && x.amount === t.amount && x.currency === t.currency
    && x.status === "settled" && ["income", "expense", "transfer"].includes(x.kind) && Math.abs(daysBetween(x.date, t.date)) <= 2);
  const pair: Tx = there
    ? { ...there, kind: "transfer", category_id: null, my_share: null, held: false, review: null, pair_id: t.id }
    : blankTx(t.user_id, {
      ...newRow(t.user_id, stableId(t.id, "pair")), account_id: other.id, date: t.date, time: t.time, amount: t.amount, currency: t.currency, kind: "transfer", direction,
      merchant: `Transfer ${direction === "in" ? "from" : "to"} ${from}`, source: t.source, seen_in: [], source_keys: [`pair:${t.id}`], ref: t.ref, pair_id: t.id,
    });
  return [upsert("transactions", [{ ...t, kind: "transfer", category_id: null, my_share: null, held: false, review: null, pair_id: pair.id }, pair])];
}
/** Undoes a transfer link. A side that Veyra added goes away; one the bank or user recorded stays, for review. */
export function unpair(d: Data, pair: Tx): Op[] {
  if (pair.seen_in.length === 0) return deleteTxs(d, [pair.id]);
  return [upsert("transactions", [{ ...pair, pair_id: null, ...(pair.direction === "in" ? { kind: "income" as const } : { kind: "expense" as const, review: "category" }) }])];
}
export function pairAll(d: Data, list: { tx: Tx; to: Account }[]): Op[] {
  const ops: Op[] = [];
  for (const { tx, to } of list) {
    const now = pairOps(d, d.transactions.find((x) => x.id === tx.id) ?? tx, to);
    d = applyOps(d, now); ops.push(...now);
  }
  return ops;
}
