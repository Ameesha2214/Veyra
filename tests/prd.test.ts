/** Acceptance tests written from "Veyra PRD.pdf". Each name starts with the PRD item it checks. */
import { describe, expect, it } from "vitest";
import { acceptReallocation, answerTransfer, confirmRefund, countCash, deleteTxs, resolveMatch, saveBudget, setCategory, addCategory, upsert } from "@/lib/actions";
import { cashInHand, coverage, dueAlerts, followUps, monthSummary, monthVerdict, reviewItems, spendOf } from "@/lib/engine";
import { ingestMails, parseMail, type Mail } from "@/lib/gmail";
import { compareWeeks, reallocation, weeklySuggestion } from "@/lib/insights";
import { toCsv } from "@/lib/csv";
import { plan, refundCandidates, toOps } from "@/lib/reconcile";
import { parseEntry } from "@/lib/voice";
import { parseHdfc } from "@/lib/hdfc";
import { applyOps, parseAmount } from "@/lib/util";
import type { Account, Bill, Data, Op, Tx } from "@/lib/types";
import { BANK, CASH, U, cat, start, tx, withTx } from "./helpers";

const NOW = new Date(2026, 11, 16, 12), T = "2026-12-16", M = "2026-12"; // Wednesday
const sum = (d: Data, m = M) => monthSummary(d, m);
const line = (d: Data, key: string, m = M) => sum(d, m).lines.find((l) => l.category.id === cat(key))!;
const run = (d: Data, ops: Op[]) => applyOps(d, ops);
const budget = (d: Data, l: Record<string, number>, now = NOW, m = M) => run(d, saveBudget(d, U, m, Object.fromEntries(Object.entries(l).map(([k, v]) => [cat(k), v * 100])), now));
const buy = (d: Data, key: string | null, rupees: number, o: Partial<Tx> = {}) => withTx(d, tx({ amount: rupees * 100, date: T, category_id: key && cat(key), ...o }));
const bank2: Account = { ...start().accounts.find((a) => a.id === BANK)!, id: "11111111-1111-4111-8111-111111111111", name: "SBI", last4: "4321" };
const card: Account = { ...bank2, id: "22222222-2222-4222-8222-222222222222", name: "HDFC credit card", kind: "card", last4: "5555" };
const world = () => { const d = run(start(), [upsert("accounts", [bank2, card])]); return { ...d, accounts: d.accounts.map((a) => (a.id === BANK ? { ...a, last4: "6789" } : a)) }; };
const raise = (d: Data, now = NOW) => { const a = dueAlerts(d, now); return { sent: a.filter((x) => !x.superseded), d: run(d, [upsert("alerts", a)]) }; };

describe("capturing expenses", () => {
  it("US-02 totals combine every account", () => {
    const d = buy(buy(buy(world(), "groceries", 100), "groceries", 200, { account_id: bank2.id }), "groceries", 50, { account_id: CASH });
    expect(sum(d).spent).toBe(350_00);
    expect(toCsv(d)).toMatch(/SBI/);
  });
  it("US-03 works with typed entry alone", () => {
    const d = buy(budget(start(), { groceries: 1000 }), "groceries", 950);
    expect(line(d, "groceries").left).toBe(50_00);
    expect(raise(d).sent.map((a) => a.threshold)).toContain(90);
  });
  it("US-08 a cash expense updates the budget and lowers cash in hand", () => {
    const d = buy(budget(run(start(), countCash(U, "2026-12-01", 2000_00)), { groceries: 1000 }), "groceries", 300, { account_id: CASH });
    expect([line(d, "groceries").left, cashInHand(d)]).toEqual([700_00, 1700_00]);
  });
});

describe("US-14 email capture", () => {
  const HDFC = "HDFC Bank InstaAlerts <alerts@hdfcbank.net>";
  const mail = (text: string, from = HDFC, subject = "Alert", id = "m1", day = 12): Mail => ({ id, from, subject, text, date: new Date(2026, 11, day, 10) });
  const read = (...a: Parameters<typeof mail>) => parseMail(world(), U, mail(...a));
  it.each([
    ["payment to a friend", "Rs.500.00 has been debited from account 6789 to VPA ravi@ybl RAVI KUMAR on 12-12-26.", { kind: "expense", amount: 500_00 }],
    ["utility auto-debit", "Rs.799.00 has been debited from account 6789 to VPA airtel@ybl AIRTEL on 12-12-26.", { kind: "expense", category_id: cat("bills") }],
    ["credit card purchase", "Rs.1200.00 was spent on your credit card ending 5555 at AMAZON on 12-12-26 at 18:45.", { kind: "expense", account_id: card.id, time: "18:45", held: false }],
    ["salary", "Rs.60000.00 has been credited to your account 6789 on 01-12-26 towards SALARY from ACME.", { kind: "income", direction: "in" }],
    ["cashback", "Cashback of Rs.50.00 has been credited to your account 6789 on 12-12-26.", { kind: "income" }],
    ["cash withdrawal", "Rs.2000.00 has been withdrawn from your account 6789 at ATM on 12-12-26.", { kind: "withdrawal" }],
    ["loan EMI", "Rs.2500.00 EMI for loan has been debited from account 6789 on 12-12-26.", { kind: "emi" }],
    ["failed payment", "Your payment of Rs.900.00 at AMAZON on 12-12-26 from account 6789 has failed.", { status: "failed" }],
  ])("recognises a %s", (_n, text, want) => expect(read(text).tx).toMatchObject(want));
  // it.fails marks a known gap: the suite tells us when it starts to work, so the mark can be removed.
  it("recognises a credit card bill payment worded 'has been received towards'", () => expect(read("Payment of Rs.8000.00 has been received towards your credit card ending 5555 on 12-12-26.").tx).toMatchObject({ kind: "card_bill", direction: "in", account_id: card.id, held: false }));
  it("treats reward points as no money", () => expect(read("You have earned 250 reward points on your card ending 5555.").tx).toBeUndefined());
  it("reads the account balance", () => expect(read("Rs.100.00 has been debited from account 6789 to VPA a@ybl CHAI on 12-12-26. Available balance is Rs.12,345.00").balance).toMatchObject({ account_id: BANK, balance: 12345_00 }));
  it("turns a subscription renewal into an upcoming bill", () => expect(read("Your Netflix subscription renews on 20 Dec 2026 for Rs. 649.", "Netflix <info@netflix.com>", "Renewal").bill).toMatchObject({ amount: 649_00, due: "2026-12-20", status: "upcoming" }));
  it("lists the items bought", () => expect(read("Order total ₹560. 2 x Paneer Roll 1 x Lassi. Paid via UPI.", "Zomato <noreply@zomato.com>", "Your order").tx!.note).toBe("2 × Paneer Roll, 1 × Lassi"));
  it("a cancelled subscription is no longer an upcoming bill", () => {
    const d = run(world(), ingestMails(world(), U, [
      mail("Your Netflix subscription renews on 20 Dec 2026 for Rs. 649.", "Netflix <info@netflix.com>", "Renewal", "a"),
      mail("Your Netflix subscription has been cancelled. You will not be charged Rs. 649 again.", "Netflix <info@netflix.com>", "Cancelled", "b", 13)]).ops);
    expect(d.bills.filter((b) => b.status === "upcoming")).toHaveLength(0);
    expect(sum(d).spent).toBe(0);
  });
  it("a transfer between own accounts, seen in two alerts, goes to the user to confirm", () => {
    let d = run(world(), ingestMails(world(), U, [
      mail("Rs.5000.00 has been debited from account 6789 to VPA me@sbi ANANYA on 12-12-26.", HDFC, "Alert", "a"),
      mail("Rs.5000.00 has been credited to your account 4321 by VPA me@hdfc ANANYA on 12-12-26.", "SBI <alerts@sbi.co.in>", "Alert", "b")]).ops);
    const t = d.transactions.find((x) => x.review === "transfer")!;
    expect(t).toBeDefined();
    d = run(d, answerTransfer(d, t, true));
    expect(sum(d).spent).toBe(0);
  });
});

describe("keeping records accurate", () => {
  it("US-05 one payment seen by the bank and a wallet asks, and counts once meanwhile", () => {
    const wallet = { ...bank2, id: "33333333-3333-4333-8333-333333333333", name: "Paytm wallet", kind: "wallet" as const, last4: null };
    let d = buy(run(world(), [upsert("accounts", [wallet])]), "food_delivery", 400, { merchant: "Swiggy", account_id: wallet.id });
    d = run(d, toOps(d, plan(d, [tx({ amount: 400_00, date: T, merchant: "Swiggy", source: "statement", source_keys: ["s1"] })])));
    expect([sum(d).spent, d.matches.length]).toEqual([400_00, 1]);
  });
  it("US-06 both amounts are kept until the user picks", () => {
    let d = buy(world(), "groceries", 1200, { merchant: "Dmart" });
    d = run(d, toOps(d, plan(d, [tx({ amount: 1240_00, date: T, merchant: "Dmart", source: "statement", source_keys: ["s2"] })])));
    expect(d.matches[0]).toMatchObject({ reason: "amount", candidate: { amount: 1240_00 } });
    expect(sum(d).spent).toBe(1200_00);
    expect(sum(run(d, resolveMatch(d, d.matches[0], "incoming"))).spent).toBe(1240_00);
  });
  it("US-07 correcting a category moves both budgets and can be undone", () => {
    const d = buy(budget(world(), { groceries: 1000, shopping: 1000 }), "groceries", 400), t = d.transactions[0];
    const e = run(d, setCategory(d, U, t, cat("shopping"), false));
    expect([line(e, "groceries").left, line(e, "shopping").left]).toEqual([1000_00, 600_00]);
    expect(line(run(e, [upsert("transactions", [t])]), "groceries").left).toBe(600_00);
  });
  it("US-15 transfers and withdrawals stay visible without counting", () => {
    const d = buy(buy(world(), null, 5000, { kind: "withdrawal" }), null, 3000, { kind: "transfer" });
    expect([sum(d).spent, d.transactions.length, cashInHand(d)]).toEqual([0, 2, 5000_00]);
  });
  it("US-16 spending falls only once a refund has arrived", () => {
    const d = buy(world(), "shopping", 900, { id: "p", merchant: "Amazon" });
    const pending = withTx(d, tx({ id: "r", amount: 900_00, date: T, kind: "refund", merchant: "Amazon", status: "pending" }));
    expect(sum(pending).spent).toBe(900_00);
    const done = run(pending, confirmRefund(pending, pending.transactions.find((t) => t.id === "r")!, pending.transactions.find((t) => t.id === "p")!));
    expect([sum(done).spent, done.transactions.find((t) => t.id === "r")!.refund_of]).toEqual([0, "p"]);
  });
  it("US-16 refunding a shared purchase takes off no more than the user's own share", () => {
    const d = buy(world(), "eating_out", 1000, { id: "p", merchant: "Dinner", my_share: 400_00 });
    const r = tx({ id: "r", amount: 1000_00, date: T, kind: "refund", merchant: "Dinner", held: true, review: "refund" });
    const e = withTx(d, r);
    const f = run(e, confirmRefund(e, r, e.transactions.find((t) => t.id === "p")!));
    expect(sum(run(f, followUps(f, NOW))).spent).toBe(0); // every change in the app is followed by followUps
  });
  it("US-16 a refund cannot be more than its purchase", () => {
    const d = buy(world(), "shopping", 500, { merchant: "Amazon" });
    expect(refundCandidates(d, tx({ amount: 900_00, date: T, kind: "refund", merchant: "Amazon" }))).toHaveLength(0);
  });
  it("US-09 each account has its own period and last update", () => {
    const c = coverage(buy(world(), "groceries", 10, { date: "2026-12-02" }), T).find((x) => x.account.id === BANK)!;
    expect(c).toMatchObject({ from: "2026-12-02", to: "2026-12-02", stale: true });
    expect(c.updated).toBeTruthy();
  });
});

describe("budgets and alerts", () => {
  it("US-01 own categories, with the safe amount left after bills", () => {
    let d = world(); const c = addCategory(U, "Pet care"); d = run(d, c.ops);
    d = run(d, saveBudget(d, U, M, { [c.id]: 1000_00 }, NOW));
    const bill: Bill = { id: "b", user_id: U, created_at: T, name: "Vet", amount: 300_00, due: "2026-12-20", category_id: c.id, monthly: false, status: "upcoming", transaction_id: null, source: "manual", source_key: null };
    d = run(withTx(d, tx({ amount: 200_00, date: T, category_id: c.id })), [upsert("bills", [bill])]);
    expect(sum(d).lines.find((l) => l.category.id === c.id)).toMatchObject({ left: 800_00, safe: 500_00 });
  });
  it("US-04 70%, 90% and past 100%, each once a month, and again next month", () => {
    let d = budget(world(), { groceries: 1000, rent: 90000 }); const seen: number[] = [];
    for (const add of [699, 1, 200, 100, 1, 500]) { d = buy(d, "groceries", add); const r = raise(d); seen.push(...r.sent.map((a) => a.threshold)); d = r.d; }
    expect(seen).toEqual([70, 90, 100]);
    const jan = new Date(2027, 0, 3, 12); d = run(d, followUps(d, jan));
    expect(raise(buy(d, "groceries", 750, { date: "2027-01-03" }), jan).sent.map((a) => a.threshold)).toEqual([70]);
  });
  it("US-04 raising the limit and crossing it again does not repeat an alert", () => {
    let d = raise(buy(budget(world(), { groceries: 1000, rent: 90000 }), "groceries", 1100)).d;
    d = buy(budget(d, { groceries: 2000 }), "groceries", 1000);
    expect(raise(d).sent).toHaveLength(0);
  });
  it("US-17 mute applies at once, for one category or all", () => {
    const d = buy(budget(world(), { groceries: 1000, rent: 90000 }), "groceries", 950), c = d.categories.find((x) => x.id === cat("groceries"))!;
    expect(raise(run(d, [upsert("categories", [{ ...c, muted: true }])])).sent).toHaveLength(0);
    expect(raise(run(d, [upsert("settings", [{ ...d.settings[0], mute_all: true }])])).sent).toHaveLength(0);
  });
  it("US-10 keeps original limit, updated limit and actual", () => {
    const d = buy(budget(budget(world(), { groceries: 5000 }), { groceries: 6000 }), "groceries", 3000), l = line(d, "groceries");
    expect([l.budget!.original_amount, l.limit, l.spent, l.left]).toEqual([5000_00, 6000_00, 3000_00, 3000_00]);
  });
  it("US-18 a bill is not spending until its payment is found", () => {
    const b: Bill = { id: "b", user_id: U, created_at: T, name: "Airtel", amount: 799_00, due: "2026-12-18", category_id: cat("bills"), monthly: false, status: "upcoming", transaction_id: null, source: "manual", source_key: null };
    let d = run(world(), [upsert("bills", [b])]);
    expect(sum(d).spent).toBe(0);
    d = buy(d, "bills", 799, { merchant: "Airtel" }); d = run(d, followUps(d, NOW));
    expect([d.bills[0].status, sum(d).spent]).toEqual(["paid", 799_00]);
  });
  it("North star: judged on the original budget, or 'not enough data'", () => {
    const nov = new Date(2026, 10, 2);
    let d = budget(budget(world(), { groceries: 1000 }, nov, "2026-11"), { groceries: 5000 }, new Date(2026, 10, 20), "2026-11");
    d = buy(d, "groceries", 900, { date: "2026-11-10" });
    expect(monthVerdict(d, "2026-11", T).verdict).toBe("unknown");
    expect(monthVerdict(buy(d, "groceries", 500, { date: "2026-11-21" }), "2026-11", T).verdict).toBe("over");
  });
});

describe("insights", () => {
  const week = () => withTx(world(), ...([["2026-12-01", 300], ["2026-12-07", 200], ["2026-12-08", 450], ["2026-12-09", 350], ["2026-12-12", 250], ["2026-12-14", 900]] as const).map(([date, a], i) => tx({ id: `f${i}`, amount: a * 100, date, merchant: "Swiggy", category_id: cat("food_delivery") })));
  it("US-11 names the purchases behind the largest change", () => expect(compareWeeks(week(), "2026-12-14").changes[0].purchases[0].id).toBe("f5"));
  it("US-12 one suggestion a week, with its purchases, and none on thin data", () => {
    expect(weeklySuggestion(week(), U, T).suggestion!.tx_ids.length).toBeGreaterThan(0);
    expect(weeklySuggestion(world(), U, T)).toMatchObject({ suggestion: null, missing: expect.stringMatching(/needs/) });
  });
  it("US-13 protects planned costs, keeps the total and waits for approval", () => {
    const d = budget(week(), { food_delivery: 2000, shopping: 3000, rent: 20000 }), s = reallocation(d, U, T)!;
    expect(s.from_category_id).not.toBe(cat("rent"));
    expect(line(d, "food_delivery").limit).toBe(2000_00);
    expect(sum(run(d, acceptReallocation(d, s, M, NOW))).limit).toBe(sum(d).limit);
  });
});

describe("counting rules and cash", () => {
  it.each([["expense", 100], ["emi", 100], ["card_bill", 0], ["transfer", 0], ["withdrawal", 0], ["saving", 0], ["income", 0], ["refund", -100]] as const)("counts %s as %i", (kind, want) => expect(spendOf(tx({ amount: 100, date: T, kind }))).toBe(want));
  it.each(["failed", "pending"] as const)("does not count a %s payment", (status) => expect(spendOf(tx({ amount: 100, date: T, status }))).toBe(0));
  it("counts a card purchase when made and not again when the bill is paid", () => expect(sum(buy(buy(world(), "shopping", 800, { account_id: card.id }), null, 800, { kind: "card_bill" })).spent).toBe(800_00));
  it("PRD example: 5,000 withdrawn, 1,200 spent, 3,800 left", () => { const d = buy(buy(world(), null, 5000, { kind: "withdrawal" }), "groceries", 1200, { account_id: CASH }); expect([sum(d).spent, cashInHand(d)]).toEqual([1200_00, 3800_00]); });
  it("cash carries into the next month and can be corrected", () => {
    const d = buy(run(world(), countCash(U, "2026-11-20", 1000_00)), "groceries", 100, { account_id: CASH });
    expect(cashInHand(d)).toBe(900_00);
    expect(cashInHand(run(d, [upsert("cash_counts", [{ id: "c", user_id: U, created_at: "2027-01-01T00:00:00Z", date: "2027-01-01", amount: 450_00 }])]))).toBe(450_00);
  });
});

describe("edge cases and budget states", () => {
  it("overspend: 5,600 of 5,000 is 600 over and lowers the total", () => { const d = buy(budget(world(), { groceries: 5000, health: 1000 }), "groceries", 5600); expect([line(d, "groceries").left, sum(d).left]).toEqual([-600_00, 400_00]); });
  it("mid-month: 3,000 of 5,000 leaves 2,000, and 3,000 at 6,000", () => { const d = buy(budget(world(), { groceries: 5000 }), "groceries", 3000); expect([line(d, "groceries").left, line(budget(d, { groceries: 6000 }), "groceries").left]).toEqual([2000_00, 3000_00]); });
  it("new month: spending restarts, limits copy, nothing unspent is carried", () => { let d = buy(budget(world(), { groceries: 5000 }), "groceries", 1000); d = run(d, followUps(d, new Date(2027, 0, 1, 9))); const l = line(d, "groceries", "2027-01"); expect([l.spent, l.limit, l.left]).toEqual([0, 5000_00, 5000_00]); expect(line(d, "groceries").spent).toBe(1000_00); });
  it("other currencies are never mixed in", () => expect(sum(buy(world(), "shopping", 50, { currency: "USD" })).spent).toBe(0));
  it("rejects invalid amounts", () => expect(["0", "-5", "abc", "1.234", ""].map(parseAmount)).toEqual([null, null, null, null, null]));
  it("a shared expense counts only the user's share", () => expect(sum(buy(world(), "eating_out", 1000, { my_share: 400_00 })).spent).toBe(400_00));
  it("one purchase paid by two methods counts both parts and nothing more", () => { const d = buy(buy(world(), "shopping", 600, { merchant: "Croma" }), "shopping", 400, { merchant: "Croma", account_id: CASH }); expect(sum(d).spent).toBe(1000_00); });
  it("an unknown merchant is Uncategorized and still in the total", () => { const d = buy(world(), null, 70, { merchant: "Zzyx", review: "category" }); expect([sum(d).uncategorized, sum(d).spent, reviewItems(d).length]).toEqual([70_00, 70_00, 1]); });
  it("a credit card or other bank's PDF is explained", () => { expect(() => parseHdfc([[{ s: "HDFC Bank Credit Card Statement", x: 0, y: 0, w: 9 }]])).toThrow(/by hand/); expect(() => parseHdfc([[{ s: "State Bank of India", x: 0, y: 0, w: 9 }]])).toThrow(/by hand/); });
  it("deleting a purchase puts its refund up for review instead of leaving spending negative", () => { let d = buy(world(), "shopping", 500, { id: "p" }); d = withTx(d, tx({ id: "r", amount: 500_00, date: T, kind: "refund", refund_of: "p", category_id: cat("shopping") })); d = run(d, deleteTxs(d, ["p"])); expect(sum(d).spent).toBe(0); });
});

describe("US-19 and voice", () => {
  it("US-19 the CSV holds every record and the amount counted", () => { const rows = toCsv(buy(buy(world(), "groceries", 10), null, 20, { kind: "transfer" })).trim().split("\r\n"); expect(rows).toHaveLength(3); expect(rows[0]).toMatch(/Counted as spending/); });
  it("R2 voice in English gives amount, merchant and category to confirm", () => expect(parseEntry(world(), "Spent 250 rupees on Swiggy", T)).toMatchObject({ amount: 250_00, merchant: "Swiggy", category_id: cat("food_delivery") }));
  it.fails("GAP R2 voice in Hindi gives amount, merchant and category to confirm", () => expect(parseEntry(world(), "स्विगी पर दो सौ पचास रुपये खर्च किए", T)).toMatchObject({ amount: 250_00, category_id: cat("food_delivery") }));
});

describe("in the PRD, not built", () => {
  it.todo("R2 voice entry in Hindi");
  it.todo("R2 statements from banks other than HDFC");
  it.todo("R3 receipt photos");
  it.todo("R3 US-20 group bill items into types such as dairy or vegetables");
  it.todo("Log of internal access to financial data");
});
