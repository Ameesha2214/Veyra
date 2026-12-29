import { describe, expect, it } from "vitest";
import { acceptReallocation, countCash, deleteTxs, saveBudget, setCategory } from "@/lib/actions";
import { cashInHand, coverage, dueAlerts, followUps, monthSummary, monthVerdict, spendOf } from "@/lib/engine";
import { compareWeeks, reallocation, weeklySuggestion } from "@/lib/insights";
import { toCsv } from "@/lib/csv";
import { applyOps, parseAmount, percentOf, sameDayNextMonth, weekStart } from "@/lib/util";
import type { Bill, Data } from "@/lib/types";
import { BANK, CASH, U, cat, start, tx, withTx } from "./helpers";

const NOW = new Date(2026, 11, 16, 12); // Wed 16 Dec 2026
const TODAY = "2026-12-16", M = "2026-12";
const line = (d: Data, key: string, m = M) => monthSummary(d, m).lines.find((l) => l.category.id === cat(key))!;
const budget = (d: Data, limits: Record<string, number>, now = NOW, month = M) =>
  applyOps(d, saveBudget(d, U, month, Object.fromEntries(Object.entries(limits).map(([k, v]) => [cat(k), v])), now));

describe("counting rules", () => {
  const a = { amount: 1000, date: TODAY };
  it.each([
    [tx({ ...a }), 1000], [tx({ ...a, kind: "emi" }), 1000], [tx({ ...a, kind: "card_bill" }), 0], [tx({ ...a, kind: "transfer" }), 0],
    [tx({ ...a, kind: "withdrawal" }), 0], [tx({ ...a, kind: "saving" }), 0], [tx({ ...a, kind: "income" }), 0],
    [tx({ ...a, kind: "refund" }), -1000], [tx({ ...a, kind: "refund", status: "pending" }), 0], [tx({ ...a, kind: "refund", held: true }), 0],
    [tx({ ...a, status: "failed" }), 0], [tx({ ...a, status: "pending" }), 0], [tx({ ...a, my_share: 400 }), 400],
    [tx({ ...a, currency: "USD" }), 0],
  ])("case %#", (t, want) => expect(spendOf(t)).toBe(want));
  it("rejects invalid amounts", () => {
    expect(parseAmount("1,234.5")).toBe(123450);
    for (const bad of ["", "0", "-5", "abc", "1.234", "1e5", "99999999999999"]) expect(parseAmount(bad)).toBeNull();
  });
});

it("works out a share from a percentage", () => {
  expect([percentOf("50", 1000_00), percentOf("33.33", 100_00), percentOf("33.3%", 999), percentOf("0", 500), percentOf("100", 501)]).toEqual([500_00, 33_33, 333, 0, 501]);
  for (const bad of ["", "101", "100.01", "-5", "abc", "1.234"]) expect(percentOf(bad, 1000)).toBeNull();
});

describe("cash in hand", () => {
  it("matches the PRD example: 5,000 out, 1,200 spent, 3,800 left", () => {
    const d = withTx(start(), tx({ amount: 5000_00, date: "2026-12-10", kind: "withdrawal" }), tx({ amount: 1200_00, date: TODAY, account_id: CASH }));
    expect(cashInHand(d)).toBe(3800_00);
    expect(monthSummary(d, M).spent).toBe(1200_00);
  });
  it("ignores older movements that a later import brings in", () => {
    const d = withTx(applyOps(start(), countCash(U, "2026-12-15", 500_00)), tx({ amount: 9000_00, date: "2026-11-02", kind: "withdrawal" }), tx({ amount: 100_00, date: TODAY, account_id: CASH }));
    expect(cashInHand(d)).toBe(400_00);
  });
});

describe("budget states", () => {
  it("recalculates what is left after a mid-month change and keeps the original", () => {
    let d = withTx(budget(start(), { groceries: 5000_00 }), tx({ amount: 3000_00, date: TODAY, category_id: cat("groceries") }));
    expect(line(d, "groceries").left).toBe(2000_00);
    d = budget(d, { groceries: 6000_00, health: 1000_00 });
    expect(line(d, "groceries").left).toBe(3000_00);
    expect(line(d, "groceries").budget!.original_amount).toBe(5000_00);
    expect(line(d, "health").budget!.original_amount).toBe(0);
    expect(d.month_plans[0].original_total).toBe(5000_00);
  });
  it("shows the overspend and takes it from the total", () => {
    const d = withTx(budget(start(), { groceries: 5000_00, health: 1000_00 }), tx({ amount: 5600_00, date: TODAY, category_id: cat("groceries") }));
    expect(line(d, "groceries").left).toBe(-600_00);
    expect(monthSummary(d, M).left).toBe(400_00);
  });
  it("copies limits into a new month, without unspent money, and lets the first week reset the original", () => {
    let d = budget(start(), { groceries: 5000_00 }, new Date(2026, 10, 3), "2026-11");
    const dec2 = new Date(2026, 11, 2);
    d = applyOps(d, followUps(d, dec2));
    expect(line(d, "groceries").limit).toBe(5000_00);
    expect(followUps(d, dec2)).toEqual([]);
    d = budget(d, { groceries: 4000_00 }, dec2);
    expect(d.month_plans.find((p) => p.month === M)!.original_total).toBe(4000_00);
    d = budget(d, { groceries: 9000_00 }, dec2);
    expect(d.month_plans.find((p) => p.month === M)!.original_total).toBe(4000_00);
  });
});

describe("alerts", () => {
  const at = (d: Data, spent: number) => withTx(d, tx({ id: "t", amount: spent, date: TODAY, category_id: cat("groceries") }));
  const raise = (d: Data) => { const a = dueAlerts(d, NOW); return { a, d: applyOps(d, [{ table: "alerts", type: "upsert", rows: a }]) }; };
  it("fires at 70, 90 and over 100, once each", () => {
    let d = budget(start(), { groceries: 1000_00 });
    expect(dueAlerts(at(d, 699_99), NOW)).toHaveLength(0);
    let r = raise(at(d, 700_00)); expect(r.a.map((a) => a.threshold)).toEqual([70]);
    r = raise(at(r.d, 900_00)); expect(r.a.map((a) => a.threshold)).toEqual([90]);
    r = raise(at(r.d, 1000_00)); expect(r.a).toHaveLength(0);
    r = raise(at(r.d, 1000_01)); expect(r.a.map((a) => a.threshold)).toEqual([100]);
    r = raise(at(raise(at(r.d, 10_00)).d, 1000_01)); expect(r.a).toHaveLength(0);
  });
  it("only announces the highest level when one expense crosses several", () => {
    const a = dueAlerts(at(budget(start(), { groceries: 1000_00 }), 1500_00), NOW);
    expect(a.filter((x) => !x.superseded).map((x) => x.threshold)).toEqual([100]);
  });
  it("respects mute and snooze, by category and for all", () => {
    const d = at(budget(start(), { groceries: 1000_00 }), 950_00);
    const c = d.categories.find((x) => x.id === cat("groceries"))!;
    expect(dueAlerts({ ...d, settings: [{ ...d.settings[0], mute_all: true }] }, NOW)).toHaveLength(0);
    expect(dueAlerts(applyOps(d, [{ table: "categories", type: "upsert", rows: [{ ...c, muted: true }] }]), NOW)).toHaveLength(0);
    const snoozed = applyOps(d, [{ table: "categories", type: "upsert", rows: [{ ...c, snooze_until: new Date(+NOW + 1000).toISOString() }] }]);
    expect(dueAlerts(snoozed, NOW)).toHaveLength(0);
    expect(dueAlerts(snoozed, new Date(+NOW + 2000))).toHaveLength(2);
  });
});

describe("upcoming bills", () => {
  const bill = (p: Partial<Bill> = {}): Bill => ({ id: "b1", user_id: U, created_at: "x", name: "Airtel", amount: 799_00, due: "2026-12-18", category_id: cat("bills"), monthly: true, status: "upcoming", transaction_id: null, source: "manual", source_key: null, ...p });
  it("never counts as spent, reserves money, then moves to paid and schedules the next one", () => {
    let d = applyOps(budget(start(), { bills: 2000_00 }), [{ table: "bills", type: "upsert", rows: [bill()] }]);
    expect(line(d, "bills")).toMatchObject({ spent: 0, left: 2000_00, safe: 1201_00 });
    d = withTx(d, tx({ id: "p", amount: 799_00, date: TODAY, merchant: "Airtel Payments", category_id: cat("bills") }));
    d = applyOps(d, followUps(d, NOW));
    expect(d.bills.find((b) => b.id === "b1")).toMatchObject({ status: "paid", transaction_id: "p" });
    expect(d.bills.find((b) => b.id !== "b1")).toMatchObject({ status: "upcoming", due: "2027-01-18" });
    expect(followUps(d, NOW)).toEqual([]);
    d = applyOps(d, deleteTxs(d, ["p"]));
    d = applyOps(d, followUps(d, NOW));
    expect(d.bills.find((b) => b.id === "b1")!.status).toBe("upcoming");
  });
  it("handles month ends", () => expect(sameDayNextMonth("2026-01-31")).toBe("2026-02-28"));
});

describe("categories", () => {
  it("moves both budgets, remembers the merchant and can be put back", () => {
    let d = withTx(start(), tx({ id: "1", amount: 100, date: TODAY, merchant: "Sharma Stores", review: "category" }), tx({ id: "2", amount: 50, date: TODAY, merchant: "SHARMA STORES", review: "category" }));
    d = applyOps(d, setCategory(d, U, d.transactions[0], cat("groceries"), true));
    expect(line(d, "groceries").spent).toBe(150);
    expect(d.rules).toHaveLength(1);
    const t = d.transactions.find((x) => x.id === "1")!;
    d = applyOps(d, setCategory(d, U, t, t.previous_category_id, false));
    expect(line(d, "groceries").spent).toBe(50);
  });
});

describe("insights", () => {
  const week = () => withTx(start(),
    ...[["2026-12-01", 300], ["2026-12-07", 200], ["2026-12-08", 450], ["2026-12-09", 350], ["2026-12-12", 250], ["2026-12-14", 900], ["2026-12-15", 100]]
      .map(([date, a], i) => tx({ id: `f${i}`, amount: (a as number) * 100, date: date as string, merchant: "Swiggy", category_id: cat("food_delivery") })));
  it("compares the same days and names the purchases", () => {
    const w = compareWeeks(week(), TODAY);
    expect(weekStart("2026-12-20")).toBe("2026-12-14");
    expect([w.now, w.before]).toEqual([1000_00, 1000_00]);
    const w2 = compareWeeks(week(), "2026-12-15");
    expect(w2.changes[0]).toMatchObject({ diff: 350_00 });
    expect(w2.changes[0].purchases[0].id).toBe("f5");
  });
  it("suggests once a week with evidence, and stays silent on thin data", () => {
    const { suggestion } = weeklySuggestion(week(), U, TODAY);
    expect(suggestion!.tx_ids.sort()).toEqual(["f1", "f2", "f3", "f4"]);
    expect(suggestion!.amount).toBe(200_00);
    const d = applyOps(week(), [{ table: "suggestions", type: "upsert", rows: [{ ...suggestion!, status: "dismissed" }] }]);
    expect(weeklySuggestion(d, U, "2026-12-18").suggestion!.status).toBe("dismissed");
    const thin = weeklySuggestion(withTx(start(), tx({ amount: 1, date: "2026-12-08" })), U, TODAY);
    expect(thin.suggestion).toBeNull(); expect(thin.missing).not.toBe("");
  });
  it("moves budget without changing the total or touching planned expenses", () => {
    let d = budget(week(), { food_delivery: 2000_00, shopping: 3000_00, rent: 20000_00 });
    const s = reallocation(d, U, TODAY)!;
    expect(s.from_category_id).toBe(cat("shopping"));
    const before = monthSummary(d, M).limit;
    d = applyOps(d, acceptReallocation(d, s, M, NOW));
    expect(monthSummary(d, M).limit).toBe(before);
    expect(line(d, "food_delivery").limit).toBe(2000_00 + s.amount!);
    expect(d.month_plans[0].original_total).toBe(before);
    expect(reallocation(d, U, TODAY)?.key).not.toBe(s.key);
    expect(reallocation(budget(week(), { food_delivery: 2000_00, rent: 20000_00 }), U, TODAY)).toBeNull();
  });
});

describe("coverage and month result", () => {
  const imp = (id: string, a: string, b: string) => ({ id, user_id: U, created_at: "2026-12-01T00:00:00Z", account_id: BANK, source: "statement" as const, file_name: "x", period_start: a, period_end: b, rows_total: 1, rows_added: 1 });
  it("flags gaps and refuses to judge an incomplete month", () => {
    let d = withTx(budget(start(), { groceries: 5000_00 }, new Date(2026, 10, 2), "2026-11"), tx({ amount: 100_00, date: "2026-11-05", category_id: cat("groceries") }));
    expect(monthVerdict(d, "2026-11", TODAY).verdict).toBe("unknown");
    d = applyOps(d, [{ table: "imports", type: "upsert", rows: [imp("a", "2026-11-01", "2026-11-10"), imp("b", "2026-11-15", "2026-11-30")] }]);
    expect(coverage(d, TODAY).find((c) => c.account.id === BANK)!.gaps).toEqual([{ from: "2026-11-11", to: "2026-11-14" }]);
    expect(monthVerdict(d, "2026-11", TODAY).verdict).toBe("unknown");
    d = applyOps(d, [{ table: "imports", type: "upsert", rows: [imp("c", "2026-11-08", "2026-11-20")] }]);
    expect(monthVerdict(d, "2026-11", TODAY).verdict).toBe("within");
  });
});

it("exports safely", () => {
  const csv = toCsv(withTx(start(), tx({ amount: 1234_50, date: TODAY, merchant: '=HYPERLINK("x")', note: "a,b" })));
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  expect(csv).toContain("1234.50");
});
