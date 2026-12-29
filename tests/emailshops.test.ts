import { describe, expect, it } from "vitest";
import { followUps, monthSummary, reviewItems } from "@/lib/engine";
import { ingestMails, parseMail, payee, rereadMails, waitingIds, type Mail } from "@/lib/gmail";
import { deleteTxs, setCategory, upsert } from "@/lib/actions";
import { applyOps } from "@/lib/util";
import type { Data, Op, Tx } from "@/lib/types";
import { BANK, U, cat, start, tx, withTx } from "./helpers";

const base = (): Data => { const d = start(); return { ...d, accounts: d.accounts.map((a) => (a.id === BANK ? { ...a, name: "HDFC Bank", last4: "6789" } : a)) }; };
const FROM = "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>";
const mail = (text: string, id = "m1", from = FROM): Mail => ({ id, from, subject: "You have done a UPI txn. Check details!", text, date: new Date(2026, 11, 12, 10) });
const read = (t: string, from?: string) => parseMail(base(), U, mail(t, "m1", from)).tx!;
const TAIL = " UPI transaction reference no.: 634612345002. If you did not do this, email support@hdfcbank.com or call 18002586161.";

describe("shop and category from bank emails", () => {
  it.each([
    ["Rs.250.00 is debited from your account ending 6789 towards VPA swiggy.stores@axb (SWIGGY) on 12-12-26." + TAIL, "Swiggy", "food_delivery"],
    ["Rs.250.00 has been debited from account 6789 to VPA q123@ybl DMART READY on 12-12-26." + TAIL, "Dmart Ready", "groceries"],
    ["Rs.250.00 has been debited from account 6789 to VPA uberrides@hdfcbank UBER INDIA SYSTEMS PVT LTD on 12-12-26." + TAIL, "Uber India Systems Pvt Ltd", "transport"],
    ["Rs.250.00 debited from a/c 6789 to APOLLO PHARMACY (apollo@ybl) on 12-12-26." + TAIL, "Apollo Pharmacy", "health"],
    ["Rs.250.00 is debited from your account ending 6789 towards VPA netflix.upi@icici on 12-12-26." + TAIL, "netflix.upi@icici", "entertainment"],
    ["Rs.250.00 is debited from your account ending 6789 towards VPA airtel.pay@ybl (BHARTI LTD) on 12-12-26." + TAIL, "Bharti Ltd", "bills"],
  ])("%s", (text, merchant, key) => expect(read(text)).toMatchObject({ merchant, category_id: cat(key), kind: "expense", held: false, review: null, date: "2026-12-12", ref: "634612345002" }));
  it("a shop Veyra does not know keeps its name and only asks for the category", () =>
    expect(read("Rs.90.00 is debited from your account ending 6789 towards VPA q99@ybl (RAVI KUMAR S) on 12-12-26." + TAIL)).toMatchObject({ merchant: "Ravi Kumar S", category_id: null, held: false, review: "category" }));
  it("names who sent money", () => expect(read("Rs.90.00 is successfully credited to your account 6789 by VPA asha@okaxis ASHA RAO on 12-12-26." + TAIL)).toMatchObject({ merchant: "Asha Rao", kind: "income" }));
  it("reads other banks' Info line", () => {
    const d = applyOps(base(), [upsert("accounts", [{ ...base().accounts.find((a) => a.id === BANK)!, id: "2".repeat(8) + "-1111-4111-8111-111111111111", name: "ICICI card", kind: "card", last4: "4321" }])]);
    expect(parseMail(d, U, mail("Your ICICI Bank Credit Card XX4321 has been used for a transaction of INR 250.00 on Dec 12, 2026 at 06:45:12. Info: SWIGGY LIMITED.", "x", "ICICI <a@icici.bank.in>")).tx).toMatchObject({ merchant: "Swiggy Limited", category_id: cat("food_delivery"), held: false });
  });
  it("does not take a help address or the user's own UPI ID for the shop", () => {
    expect(payee("Paid. Email support@hdfcbank.com for help.", false)).toBeNull();
    expect(payee("sent from VPA me@okhdfcbank to VPA zomato@ybl (ZOMATO) on 12-12-26", false)).toEqual({ id: "zomato@ybl", name: "ZOMATO" });
    expect(payee("ids a@ybl and b@ybl were mentioned", false)).toBeNull();
  });
  it("remembers a category the user chose, for the next email", () => {
    const text = "Rs.90.00 is debited from your account ending 6789 towards VPA q99@ybl (RAVI TEA STALL) on 12-12-26." + TAIL;
    let d = applyOps(base(), ingestMails(base(), U, [mail(text)]).ops);
    d = applyOps(d, setCategory(d, U, d.transactions[0], cat("eating_out"), true));
    expect(parseMail(d, U, mail(text, "m2")).tx).toMatchObject({ category_id: cat("eating_out"), review: null });
  });
});

describe("payments captured before", () => {
  const SW = "Rs.250.00 is debited from your account ending 6789 towards VPA swiggy.stores@axb (SWIGGY) on 12-12-26." + TAIL;
  const stuck = (id: string, o: Partial<Tx> = {}) => tx({ id: `t-${id}`, amount: 250_00, date: "2026-12-12", merchant: "Hdfc Bank Instaalerts", source: "email", seen_in: ["email"], source_keys: [`gmail:${id}`], held: true, review: "email", ref: "634612345002", ...o });
  const run = (d: Data, ops: Op[]) => { const e = applyOps(d, ops); return applyOps(e, followUps(e, new Date(2026, 11, 16))); };
  it("get their shop and category, and start counting", () => {
    const d = withTx(base(), stuck("a")); expect(waitingIds(d)).toEqual(["a"]);
    const r = rereadMails(d, U, [mail(SW, "a")]), e = run(d, r.ops);
    expect(r.fixed).toBe(1); expect(e.transactions).toHaveLength(1);
    expect(e.transactions[0]).toMatchObject({ id: "t-a", merchant: "Swiggy", category_id: cat("food_delivery"), held: false });
    expect(monthSummary(e, "2026-12").spent).toBe(250_00); expect(reviewItems(e)).toHaveLength(0); expect(waitingIds(e)).toEqual([]);
  });
  it("join a payment that is already recorded instead of counting twice", () => {
    const d = withTx(base(), stuck("a", { ref: null }), tx({ id: "typed", amount: 250_00, date: "2026-12-12", merchant: "Swiggy", category_id: cat("food_delivery") }));
    const e = run(d, rereadMails(d, U, [mail(SW, "a")]).ops);
    expect(e.transactions.map((t) => t.id)).toEqual(["typed"]); expect(monthSummary(e, "2026-12").spent).toBe(250_00);
  });
  it("leave alone what the user answered or deleted", () => {
    const answered = withTx(base(), stuck("a", { held: false, review: null, merchant: "My lunch", category_id: cat("eating_out") }));
    expect(rereadMails(answered, U, [mail(SW, "a")]).ops).toEqual([]);
    const d = withTx(base(), stuck("a")), gone = applyOps(d, deleteTxs(d, ["t-a"]));
    expect(waitingIds(gone)).toEqual([]); expect(rereadMails(gone, U, [mail(SW, "a")]).ops).toEqual([]);
  });
  it("give income its sender's name without changing the amount", () => {
    const d = withTx(base(), stuck("a", { kind: "income", direction: "in", held: false, review: null }));
    const e = run(d, rereadMails(d, U, [mail("Rs.250.00 is successfully credited to your account 6789 by VPA asha@okaxis ASHA RAO on 12-12-26." + TAIL, "a")]).ops);
    expect(e.transactions[0]).toMatchObject({ merchant: "Asha Rao", amount: 250_00, kind: "income", held: false });
  });
});
