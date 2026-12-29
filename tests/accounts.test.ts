import { describe, expect, it } from "vitest";
import { accountBalance, money, ownTransfer, pairAll, setBalance, unpair } from "@/lib/accounts";
import { importOps, statementTxs } from "@/lib/actions";
import { cashInHand, monthSummary } from "@/lib/engine";
import { plan } from "@/lib/reconcile";
import { daysWithRecords, monthsWithRecords, rangeOf, runningTotal, incomeOf, split } from "@/lib/periods";
import { spendOf } from "@/lib/engine";
import { applyOps } from "@/lib/util";
import type { Account, Data } from "@/lib/types";
import type { Statement, StatementRow } from "@/lib/hdfc";
import { BANK, CASH, U, cat, start, tx, withTx } from "./helpers";

const M = "2026-11";
const acct = (p: Partial<Account>): Account => ({ id: "11111111-1111-4111-8111-111111111111", user_id: U, created_at: "2026-01-01", name: "ICICI Bank", kind: "bank", last4: null, balance: null, balance_on: null, ...p });
const row = (date: string, narration: string, amount: number, dir: "in" | "out", balance: number): StatementRow => ({ line: 1, date, narration, ref: null, amount, dir, balance, problem: null });
const st = (rows: StatementRow[], last4 = "6789"): Statement => ({ account_last4: last4, holder: "ANANYA R SHARMA", from: "2026-11-01", to: "2026-11-30", rows, broken: [], warnings: [] });
const A = [
  row("2026-11-02", "UPI-SWIGGY-S@YBL-YESB0YBLUPI-1", 500_00, "out", 9500_00),
  row("2026-11-05", "IMPS-631234567890-ANANYA R SHARMA-ICIC-XXXXXXXX4321-SAVINGS", 3000_00, "out", 6500_00),
  row("2026-11-09", "ATW-416021XXXXXX1234-S1ANBG12-BANGALORE", 1000_00, "out", 5500_00),
];
function load(d: Data, s: Statement, id = BANK): Data {
  const a = d.accounts.find((x) => x.id === id)!;
  const rows = statementTxs(d, U, s, a);
  const own = rows.flatMap(({ tx: t }) => { const o = ownTransfer(d.accounts, a, U, t.note, s.holder); return o ? [{ tx: t, to: o.to }] : []; });
  const isOwn = new Set(own.map((o) => o.tx.id));
  const fresh = own.flatMap((o) => (o.to && !d.accounts.some((x) => x.id === o.to!.id) ? [o.to] : []));
  const planned = plan(d, rows.map(({ tx: t }) => (isOwn.has(t.id) ? { ...t, kind: "transfer" as const, category_id: null, review: null } : t)));
  let next = applyOps(d, [{ table: "accounts", type: "upsert", rows: fresh }, ...importOps(d, U, s, a, planned, "x")]);
  const added = new Set(planned.filter((p) => p.verdict === "new").map((p) => p.tx.id));
  next = applyOps(next, pairAll(next, own.flatMap((o) => (o.to && added.has(o.tx.id) ? [{ tx: o.tx, to: o.to }] : []))));
  return next;
}

describe("own transfers", () => {
  const self = acct({ id: BANK, name: "HDFC Bank" });
  const go = (n: string, accounts: Account[] = [self], holder = "ANANYA R SHARMA") => ownTransfer(accounts, self, U, n, holder);
  it("finds the bank from the name, code or last four digits", () => {
    expect(go(A[1].narration)!.to).toMatchObject({ name: "ICICI Bank", last4: "4321", balance: null });
    expect(go("UPI-ANANYA SHARMA-A@OKSBI-SBIN0001234-6312-SELF")!.to!.name).toBe("State Bank of India");
    const known = acct({ last4: "4321" });
    expect(go("IMPS-1-SOMEONE-ICIC-XXXX4321-X", [self, known])!.to!.id).toBe(known.id);
    expect(go(A[1].narration, [self, acct({})])!.to!.id).toBe(acct({}).id);
  });
  it("leaves other people, shops and cash alone", () => {
    for (const n of ["UPI-RAVI SHARMA-R@OKICICI-ICIC0001234-1-RENT", "UPI-ANANYA IYER-A@YBL-ICIC0001234-1", A[0].narration, A[2].narration]) expect(go(n)).toBeNull();
    expect(go(A[1].narration, [self], "ANANYA")).toBeNull();
  });
});

describe("balances", () => {
  it("shows every account after one upload, and never invents an unknown balance", () => {
    const d = load(start(), st(A));
    const [hdfc, icici] = [d.accounts.find((a) => a.id === BANK)!, d.accounts.find((a) => a.name === "ICICI Bank")!];
    expect(hdfc.name).toBe("HDFC Bank");
    expect(accountBalance(d, hdfc)).toBe(5500_00);
    expect(accountBalance(d, icici)).toBeNull();
    expect(cashInHand(d)).toBe(1000_00);
    expect(money(d)).toMatchObject({ total: 6500_00, unknown: 1 });
    expect(monthSummary(d, M).spent).toBe(500_00);
    const twice = load(d, st(A));
    expect(twice.transactions).toHaveLength(d.transactions.length);
    expect(twice.accounts).toHaveLength(3);
  });
  it("moves the other account's balance, once, even when its own statement follows", () => {
    let d = start();
    const second = acct({ id: "22222222-2222-4222-8222-222222222222", name: "HDFC savings", last4: "4321", balance: 1000_00, balance_on: "2026-11-01" });
    d = load(applyOps(d, [{ table: "accounts", type: "upsert", rows: [second] }]), st(A));
    const bal = (x: Data) => accountBalance(x, x.accounts.find((a) => a.id === second.id)!);
    expect(bal(d)).toBe(4000_00);
    d = load(d, st([row("2026-11-05", "IMPS-631234567890-ANANYA R SHARMA-HDFC-XXXXXXXX6789-SAVINGS", 3000_00, "in", 4000_00), row("2026-11-08", "UPI-ZOMATO-Z@YBL-YESB0YBLUPI-2", 200_00, "out", 3800_00)], "4321"), second.id);
    expect(bal(d)).toBe(3800_00);
    expect(d.transactions.filter((t) => t.kind === "transfer")).toHaveLength(2);
    expect(d.matches).toHaveLength(0);
    expect(accountBalance(d, d.accounts.find((a) => a.id === BANK)!)).toBe(5500_00);
    expect(monthSummary(d, M).spent).toBe(700_00);
    // Breaking the link keeps a side its own bank recorded, and removes one that Veyra added.
    const real = d.transactions.find((t) => t.kind === "transfer" && t.account_id === second.id)!;
    expect(applyOps(d, unpair(d, real)).transactions.find((t) => t.id === real.id)).toMatchObject({ kind: "income", pair_id: null });
    expect(applyOps(d, unpair(d, { ...real, seen_in: [] })).transactions.some((t) => t.id === real.id)).toBe(false);
  });
  it("moves from the balance the user gave, and tracks what a card is owed", () => {
    const today = "2026-12-16";
    let d = withTx(start(), tx({ amount: 100_00, date: today }));
    d = applyOps(d, [{ table: "accounts", type: "upsert", rows: [setBalance(d, d.accounts.find((a) => a.id === BANK)!, 2000_00, today)] }]);
    const bank = () => accountBalance(d, d.accounts.find((a) => a.id === BANK)!);
    expect(bank()).toBe(2000_00);
    d = withTx(d, tx({ amount: 300_00, date: today }), tx({ amount: 50_00, date: today, status: "failed" }), tx({ amount: 999_00, date: "2026-12-01" }));
    expect(bank()).toBe(1700_00);
    const card = acct({ kind: "card", name: "Card", balance: 500_00, balance_on: "2026-12-01" });
    d = withTx(applyOps(d, [{ table: "accounts", type: "upsert", rows: [card] }]), tx({ amount: 200_00, date: today, account_id: card.id }), tx({ amount: 600_00, date: today, kind: "card_bill" }));
    expect(accountBalance(d, card)).toBe(100_00);
    expect(bank()).toBe(1100_00);
  });
});

describe("charts and calendar", () => {
  const d = withTx(start(), tx({ amount: 100, date: "2026-11-30", category_id: cat("groceries") }), tx({ amount: 200, date: "2026-12-02", category_id: cat("groceries") }),
    tx({ amount: 50, date: "2026-12-04", account_id: CASH }), tx({ amount: 900, date: "2026-12-01", kind: "income" }), tx({ amount: 20, date: "2026-12-04", kind: "refund", category_id: cat("groceries") }));
  it("adds up day by day and stops today", () => {
    expect(runningTotal(d, "2026-12-01", "2026-12-31", "2026-12-05", spendOf)).toEqual([0, 200, 200, 230, 230]);
    expect(runningTotal(d, "2026-12-01", "2026-12-31", "2026-12-02", incomeOf)).toEqual([900, 900]);
  });
  it("finds the month or week, across a month end", () => {
    expect(rangeOf(d, { month: "2026-12", day: null }, "month", "2026-12-05")).toEqual({ from: "2026-12-01", to: "2026-12-31", prevFrom: "2026-11-01", prevTo: "2026-11-30" });
    expect(rangeOf(d, { month: "2026-12", day: "2026-12-02" }, "week", "2026-12-20")).toMatchObject({ from: "2026-11-30", to: "2026-12-06", prevFrom: "2026-11-23" });
    expect(rangeOf(d, { month: "2026-11", day: null }, "week", "2026-12-20").from).toBe("2026-11-30");
  });
  it("splits spending so the slices add up, in at most eight colours", () => {
    expect(split(d, "2026-12-01", "2026-12-31")).toMatchObject({ total: 230, slices: [{ name: "Groceries", amount: 180 }, { name: "Uncategorized", amount: 50, slot: 0 }] });
    const many = withTx(start(), ...start().categories.map((c, i) => tx({ amount: 100 + i, date: "2026-12-01", category_id: c.id })));
    const s = split(many, "2026-12-01", "2026-12-31");
    expect(new Set(s.slices.filter((x) => x.slot).map((x) => x.slot)).size).toBe(8);
    expect(s.total).toBe(monthSummary(many, "2026-12").spent);
  });
  it("offers only days and months with records", () => {
    expect([...daysWithRecords(d, "2026-12-02")].sort()).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
    expect([...monthsWithRecords(d, "2026-12-05")].sort()).toEqual(["2026-11", "2026-12"]);
  });
});
