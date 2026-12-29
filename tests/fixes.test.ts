import { describe, expect, it } from "vitest";
import { accountBalance } from "@/lib/accounts";
import { deleteTxs, upsert } from "@/lib/actions";
import { catchUpSince, followUps, monthSummary, usualAccount } from "@/lib/engine";
import { ingestMails, parseMail, type Mail } from "@/lib/gmail";
import { applyOps } from "@/lib/util";
import type { Account, Data, Op } from "@/lib/types";
import { BANK, CASH, U, cat, start, tx, withTx } from "./helpers";

const NOW = new Date(2026, 11, 16, 12), T = "2026-12-16";
const run = (d: Data, ops: Op[]) => applyOps(d, ops), settle = (d: Data) => run(d, followUps(d, NOW));
const bank = start().accounts.find((a) => a.id === BANK)!;
const early: Account = { ...bank, id: "00000000-0000-4000-8000-0000000000aa", name: "Later bank", last4: "4321", created_at: "2099-01-01T00:00:00Z" };
const card: Account = { ...bank, id: "22222222-2222-4222-8222-222222222222", name: "Card", kind: "card", last4: "5555", balance: 8000_00, balance_on: "2026-12-01" };
const two = () => { const d = run(start(), [upsert("accounts", [early])]); return { ...d, accounts: [...d.accounts].sort((a, b) => a.id.localeCompare(b.id)) }; };

describe("account suggested for a new record", () => {
  it("is the first one added, whatever order the database returns", () => expect(usualAccount(two())).toBe(BANK));
  it("then the one last paid from by hand, ignoring cash and statements", () => {
    const d = withTx(two(), tx({ amount: 1, date: T, account_id: early.id, created_at: "2026-12-10T00:00:00Z" }),
      tx({ amount: 1, date: T, account_id: CASH, created_at: "2026-12-11T00:00:00Z" }), tx({ amount: 1, date: T, account_id: BANK, source: "statement", created_at: "2026-12-12T00:00:00Z" }));
    expect(usualAccount(d)).toBe(early.id);
  });
});

describe("refunds on shared costs", () => {
  const dinner = tx({ id: "p", amount: 1000_00, date: T, my_share: 333_33, category_id: cat("eating_out") });
  const back = (id: string, amount: number) => tx({ id, amount, date: T, kind: "refund", refund_of: "p", category_id: cat("eating_out") });
  const spent = (d: Data) => monthSummary(d, "2026-12").spent;
  it("part refunds are in proportion and add up exactly", () => {
    expect(spent(settle(withTx(start(), { ...dinner, my_share: 400_00 }, back("a", 500_00))))).toBe(200_00);
    expect(spent(settle(withTx(start(), dinner, back("a", 333_33), back("b", 333_33), back("c", 333_34))))).toBe(0);
  });
  it("follow a later change to the share, and settle once", () => {
    let d = settle(withTx(start(), dinner, back("a", 1000_00)));
    d = settle(run(d, [upsert("transactions", [{ ...dinner, my_share: null }])]));
    expect(spent(d)).toBe(0);
    d = settle(run(d, [upsert("transactions", [{ ...dinner, my_share: 0 }])]));
    expect(spent(d)).toBe(0);
    expect(followUps(d, NOW)).toEqual([]);
  });
  it("forget the share when the purchase is deleted", () => {
    const d = settle(withTx(start(), dinner, back("a", 1000_00)));
    expect(settle(run(d, deleteTxs(d, ["p"]))).transactions[0]).toMatchObject({ my_share: null, held: true });
  });
});

describe("emails", () => {
  const world = () => { const d = run(start(), [upsert("accounts", [card])]); return { ...d, accounts: d.accounts.map((a) => (a.id === BANK ? { ...a, last4: "6789", balance: 20000_00, balance_on: "2026-12-01" } : a)) }; };
  const mail = (text: string, from: string, id = "m", day = 12): Mail => ({ id, from, subject: "Notice", text, date: new Date(2026, 11, day, 10) });
  const HDFC = "HDFC <alerts@hdfcbank.net>", APP = "App Store <no-reply@apps.com>";
  const bills = (...m: Mail[]) => run(world(), ingestMails(world(), U, m).ops).bills.map((b) => [b.amount / 100, b.status]);
  const music = mail("Your Music subscription renews on 20 Dec 2026 for Rs. 119.", APP, "a"), video = mail("Your Video subscription renews on 22 Dec 2026 for Rs. 299.", APP, "b");
  it.each([
    "Your subscription renews on 20 Dec 2026 for Rs. 649 unless cancelled.",
    "Your subscription will renew on 20 Dec 2026 for Rs. 649. If cancelled, you keep access.",
    "Payment due by 20 Dec 2026: Rs. 649. The subscription can be cancelled any time.",
  ])("still a bill: %s", (t) => expect(parseMail(world(), U, mail(t, "Netflix <i@netflix.com>")).bill).toBeDefined());
  it("cancels only the bill that is meant when one sender has several", () => {
    expect(bills(music, video, mail("Your Video subscription has been cancelled. Rs. 299 will not be charged.", APP, "c", 13))).toEqual([[119, "upcoming"], [299, "cancelled"]]);
    expect(bills(music, video, mail("Your subscription has been cancelled.", APP, "c", 13))).toEqual([[119, "upcoming"], [299, "upcoming"]]);
  });
  it("a cancelled order is not a cancelled subscription", () => expect(parseMail(world(), U, mail("Your order of Rs. 500 was cancelled.", "Shop <a@shop.com>")).cancelled).toBeUndefined());
  it("a card payment lowers both balances once, seen from either side or both", () => {
    const cardSide = mail("Payment of Rs.8000.00 has been received towards your credit card ending 5555 on 12-12-26.", HDFC, "c");
    const bankSide = mail("Rs.8000.00 has been debited from account 6789 towards credit card payment on 12-12-26.", HDFC, "d");
    const left = (d: Data) => [BANK, card.id].map((id) => accountBalance(d, d.accounts.find((a) => a.id === id)!)! / 100);
    const both = settle(run(world(), ingestMails(world(), U, [cardSide, bankSide]).ops));
    expect(left(both)).toEqual([12000, 0]);
    expect(monthSummary(both, "2026-12").spent).toBe(0);
    expect(left(settle(run(world(), ingestMails(world(), U, [cardSide]).ops)))[1]).toBe(0);
  });
});

describe("weekly reminder", () => {
  const typed = (date: string) => withTx(start(), tx({ amount: 1, date }));
  it("asks after seven days, and again a week after 'nothing to add'", () => {
    expect(catchUpSince(typed("2026-12-10"), T, null)).toBeNull();
    expect(catchUpSince(typed("2026-12-09"), T, null)).toBe("2026-12-09");
    expect(catchUpSince(typed("2026-12-01"), T, "2026-12-10")).toBeNull();
    expect(catchUpSince(typed("2026-12-01"), T, "2026-12-09")).toBe("2026-12-01");
  });
  it("leaves statement users to the statement note", () => {
    const d = run(typed("2026-12-01"), [upsert("imports", [{ id: "i", user_id: U, created_at: T, account_id: BANK, source: "statement", file_name: "x", period_start: "2026-11-01", period_end: "2026-11-30", rows_total: 1, rows_added: 1 }])]);
    expect(catchUpSince(d, T, null)).toBeNull();
  });
});
