import { describe, expect, it } from "vitest";
import { decodeBody, findDate, ingestMails, parseMail, type Mail } from "@/lib/gmail";
import { plan, toOps } from "@/lib/reconcile";
import { applyOps } from "@/lib/util";
import { monthSummary } from "@/lib/engine";
import { BANK, U, cat, start, tx, withTx } from "./helpers";

const base = () => { const d = start(); return { ...d, accounts: d.accounts.map((a) => (a.id === BANK ? { ...a, last4: "6789" } : a)) }; };
const mail = (text: string, from = "HDFC Bank InstaAlerts <alerts@hdfcbank.net>", subject = "Alert", id = "m1"): Mail => ({ id, from, subject, text, date: new Date(2026, 11, 12, 10) });
const go = (text: string, from?: string, subject?: string) => parseMail(base(), U, mail(text, from, subject));
const SWIGGY = "Dear Customer, Rs.412.50 has been debited from account 6789 to VPA swiggy@ybl SWIGGY on 12-12-26. Your UPI transaction reference number is 634612345002.";

describe("email capture", () => {
  it("counts a clear bank alert", () => {
    expect(go(SWIGGY).tx).toMatchObject({ amount: 412_50, kind: "expense", merchant: "Swiggy", date: "2026-12-12", held: false, category_id: cat("food_delivery"), ref: "634612345002", account_id: BANK });
  });
  it.each([
    ["Rs.300.00 is successfully credited to your account 6789 by VPA a@ybl RAVI on 12-12-26. reference number is 634612345009", { kind: "income", direction: "in" }],
    ["Rs.5000.00 has been withdrawn from your account 6789 at ATM on 12-12-26.", { kind: "withdrawal", held: false }],
    ["Your transaction of Rs.900.00 at AMAZON on 12-12-26 from account 6789 was declined.", { status: "failed" }],
    ["Refund of Rs.900.00 has been credited to your account 6789 on 12-12-26.", { kind: "refund", held: true }],
    ["Refund of Rs.900.00 has been initiated to your account 6789 and will be credited in 5 days.", { kind: "refund", status: "pending" }],
    ["Rs.2500.00 EMI for loan has been debited from account 6789 on 12-12-26.", { kind: "emi", category_id: cat("emi") }],
  ])("%s", (text, want) => expect(go(text).tx).toMatchObject(want));
  it("holds receipts and look-alike senders until the user confirms", () => {
    expect(go("Order total ₹560. 2 x Paneer Roll 1 x Lassi. Paid via UPI.", "Zomato <noreply@zomato.com>", "Your order").tx).toMatchObject({ held: true, review: "email", amount: 560_00, note: "2 × Paneer Roll, 1 × Lassi" });
    expect(go(SWIGGY, "HDFC <alerts@hdfcbank.net.evil.com>").tx!.held).toBe(true);
    expect(go(SWIGGY, "\"alerts@hdfcbank.net\" <x@evil.com>").tx!.held).toBe(true);
  });
  it("turns due notices into upcoming bills", () => {
    const r = go("Your Airtel bill amount is Rs. 799. Due date: 20 Dec 2026.", "Airtel <ebill@airtel.com>", "Your bill");
    expect(r.tx).toBeUndefined();
    expect(r.bill).toMatchObject({ name: "Airtel", amount: 799_00, due: "2026-12-20", status: "upcoming" });
  });
  it("ignores codes, points and offers", () => {
    expect(go("123456 is the OTP for your transaction of Rs.500").tx).toBeUndefined();
    expect(go("You earned 500 reward points on your purchase worth Rs.500").tx).toBeUndefined();
    expect(go("Flat Rs.200 off this weekend!", "Shop <a@b.com>").tx).toBeUndefined();
  });
  it("does not double count the bank alert, the statement row and a repeat sync", () => {
    let d = withTx(base(), tx({ amount: 412_50, date: "2026-12-12", merchant: "Swiggy", source: "statement", source_keys: ["stmt:x"], ref: "0000634612345002" }));
    for (let i = 0; i < 2; i++) d = applyOps(d, toOps(d, plan(d, [go(SWIGGY).tx!])));
    expect(d.transactions).toHaveLength(1);
    expect(monthSummary(d, "2026-12").spent).toBe(412_50);
  });
  it("joins a receipt to its bank alert but asks about two alike bank alerts", () => {
    const zomato = "Rs.560.00 has been debited from account 6789 to VPA z@ybl ZOMATO on 12-12-26. ";
    const receipt = mail("Order total ₹560. Paid via UPI.", "Zomato <noreply@zomato.com>", "Your order", "r1");
    let d = applyOps(base(), ingestMails(base(), U, [receipt, mail(zomato, undefined, undefined, "b1")]).ops);
    expect(d.transactions).toHaveLength(1);
    expect(d.transactions[0].held).toBe(false);
    d = applyOps(base(), ingestMails(base(), U, [mail(zomato, undefined, undefined, "b1"), mail(zomato, undefined, undefined, "b2")]).ops);
    expect(d.matches).toHaveLength(1);
  });
  it("reads dates and bodies", () => {
    expect(findDate("on 5 Jan, 2027")).toBe("2027-01-05");
    expect(findDate("by Dec 31, 2026")).toBe("2026-12-31");
    expect(findDate("31-02-26")).toBeNull();
    const data = Buffer.from("<style>x</style><p>&#8377;5&nbsp;paid</p>").toString("base64url");
    expect(decodeBody({ parts: [{ mimeType: "text/html", body: { data } }] }).trim()).toBe("₹5 paid");
  });
});
