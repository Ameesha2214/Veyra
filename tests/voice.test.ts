import { describe, expect, it } from "vitest";
import { upsert } from "@/lib/actions";
import { parseEntries, parseEntry, spokenValue, toDigits } from "@/lib/voice";
import type { Account } from "@/lib/types";
import { applyOps } from "@/lib/util";
import { BANK, CASH, cat, start } from "./helpers";

const T = "2026-12-29"; // a Tuesday
const base = start(), bank = base.accounts.find((a) => a.id === BANK)!;
const acct = (id: string, name: string, kind: Account["kind"]): Account => ({ ...bank, id, name, kind });
const d = applyOps(base, [upsert("accounts", [{ ...bank, name: "HDFC Bank" }, acct("icici", "ICICI Bank", "bank"), acct("card", "Axis credit card", "card")])]);
const say = (s: string) => parseEntry(d, s, T);

describe("spoken numbers", () => {
  it.each([
    ["two hundred and fifty", "250"], ["one thousand two hundred", "1200"], ["1.5 lakh", "150000"], ["2 lakh 50 thousand", "250000"], ["2k", "2000"],
    ["two fifty", "250"], ["twelve fifty", "1250"], ["a hundred", "100"], ["twenty five thousand five hundred and one", "25501"], ["one point five lakh", "150000"],
    ["1,250", "1250"], ["500 and 200", "500 and 200"], ["rent and food", "rent and food"], ["twenty-five", "25"],
  ])("%s", (a, b) => expect(toDigits(a)).toBe(b));
  it.each([
    ["amount", "₹2,500.50", "2500.50"], ["amount", "five hundred rupees", "500"], ["amount", "20 rupees 50 paise", "20.50"], ["amount", "zero", "0"], ["amount", "hello", null],
    ["percent", "fifty percent", "50"], ["percent", "150 percent", null], ["digits", "four three double one", "4311"], ["digits", "43 21", "4321"], ["currency", "US dollars", "USD"],
    ["text", "corner shop.", "Corner shop"], ["date", "yesterday", "2026-12-28"], ["date", "last tuesday", "2026-12-22"], ["date", "on monday", "2026-12-28"], ["date", "31st", "2026-10-31"],
    ["date", "fifth of December", "2026-12-05"], ["date", "December 30", "2025-12-30"], ["date", "3 days ago", "2026-12-26"], ["date", "banana", null], ["date", "31 February", null],
    ["due", "5th January", "2027-01-05"], ["due", "5th", "2027-01-05"], ["due", "tomorrow", "2026-12-30"],
  ] as const)("%s: %s", (k, a, b) => expect(spokenValue(k, a, T)).toBe(b));
});

describe("a whole record", () => {
  it.each([
    ["I spent 250 rupees on Swiggy yesterday", { amount: 250_00, merchant: "Swiggy", category_id: cat("food_delivery"), date: "2026-12-28", kind: "expense" }],
    ["Paid ₹1,500 to Ramesh for rent", { amount: 1500_00, merchant: "Ramesh", note: "Rent", category_id: cat("rent") }],
    ["bought milk for 60 rupees in cash", { amount: 60_00, merchant: "Milk", category_id: cat("groceries"), account_id: CASH }],
    ["2 coffees 120 at Third Wave", { amount: 120_00, merchant: "Third Wave", category_id: cat("eating_out") }],
    ["Uber 340 on 12th December", { amount: 340_00, merchant: "Uber", date: "2026-12-12", category_id: cat("transport") }],
    ["spent five hundred at DMart from HDFC", { amount: 500_00, merchant: "Dmart", account_id: BANK, category_id: cat("groceries") }],
    ["I paid 1200 rupees for dinner, my share is 400", { amount: 1200_00, merchant: "Dinner", share: { value: "400", unit: "rupees" }, category_id: cat("eating_out") }],
    ["dinner 1200 rupees my share is 50%", { amount: 1200_00, share: { value: "50", unit: "percent" } }],
    ["movie tickets 900 split between 3", { amount: 900_00, share: { value: "300", unit: "rupees" }, category_id: cat("entertainment") }],
    ["withdrew 2000 from ATM", { amount: 2000_00, kind: "withdrawal", merchant: "" }],
    ["transferred 5000 from HDFC to ICICI", { amount: 5000_00, kind: "transfer", account_id: BANK, to_account_id: "icici" }],
    ["transferred 5000 to Ramesh", { amount: 5000_00, kind: "expense", merchant: "Ramesh" }],
    ["deposited 3000 cash into HDFC", { kind: "transfer", account_id: CASH, to_account_id: BANK }],
    ["received salary of 60,000 from Acme", { amount: 60000_00, kind: "income", merchant: "Acme", category_id: null }],
    ["paid salary 3000 to the maid", { amount: 3000_00, kind: "expense", merchant: "Maid" }],
    ["paid credit card bill 8000 from HDFC", { amount: 8000_00, kind: "card_bill", account_id: BANK, merchant: "Credit card bill" }],
    ["paid EMI of 4500 to Bajaj", { amount: 4500_00, kind: "emi", category_id: cat("emi"), merchant: "Bajaj" }],
    ["got refund of 300 from Amazon", { amount: 300_00, kind: "refund", merchant: "Amazon" }],
    ["Amazon 799 on my Axis credit card", { amount: 799_00, account_id: "card", merchant: "Amazon" }],
    ["20 dollars on Netflix", { amount: 20_00, currency: "USD", merchant: "Netflix" }],
    ["electricity bill 1430", { amount: 1430_00, merchant: "Electricity Bill", category_id: cat("bills") }],
    ["paid 250 to swiggy by UPI", { merchant: "Swiggy", account_id: null }],
    ["500 rupees at Swiggy and 200 rupees at Uber", { several: true }],
    ["hello there", { amount: null }],
  ])("%s", (s, want) => expect(say(s)).toMatchObject(want));
});

describe("several records in one go", () => {
  const Y = "2026-12-28";
  const all = (s: string) => parseEntries(d, s, T).map((x) => [x.merchant || x.kind, (x.amount ?? 0) / 100, x.date, ...(x.account_id ? [x.account_id] : [])]);
  it.each([
    ["I spent 250 on Swiggy and 60 for milk in cash", [["Swiggy", 250, null], ["Milk", 60, null, CASH]]],
    ["250 rupees on Swiggy, 340 on Uber, and 60 for milk", [["Swiggy", 250, null], ["Uber", 340, null], ["Milk", 60, null]]],
    ["Yesterday I paid 250 to Swiggy and 340 to Uber", [["Swiggy", 250, Y], ["Uber", 340, Y]]],
    ["250 on dmart, 200 on swiggy yesterday", [["Dmart", 250, null], ["Swiggy", 200, Y]]],
    ["250 on dmart 200 on swiggy yesterday", [["Dmart", 250, null], ["Swiggy", 200, Y]]],
    ["250 on dmart, 200 on swiggy yesterday in cash", [["Dmart", 250, null], ["Swiggy", 200, Y, CASH]]],
    ["Yesterday, 250 on dmart, 200 on swiggy", [["Dmart", 250, Y], ["Swiggy", 200, Y]]],
    ["250 on Swiggy and 340 on Uber, both yesterday", [["Swiggy", 250, Y], ["Uber", 340, Y]]],
    ["250 on Swiggy and 340 on Uber yesterday", [["Swiggy", 250, null], ["Uber", 340, Y]]],
    ["250 on Swiggy yesterday and 340 on Uber today", [["Swiggy", 250, Y], ["Uber", 340, T]]],
    ["250 on Swiggy yesterday and 340 on Uber", [["Swiggy", 250, Y], ["Uber", 340, null]]],
    ["Swiggy 250 Uber 300 milk 60", [["Swiggy", 250, null], ["Uber", 300, null], ["Milk", 60, null]]],
    ["spent 250 on Swiggy 300 on Uber 60 for milk", [["Swiggy", 250, null], ["Uber", 300, null], ["Milk", 60, null]]],
    ["two hundred and fifty on Swiggy and three hundred on Uber", [["Swiggy", 250, null], ["Uber", 300, null]]],
    ["Marks and Spencer 900 and Uber 200", [["Marks And Spencer", 900, null], ["Uber", 200, null]]],
    ["Uber 200 and Marks and Spencer 900", [["Uber", 200, null], ["Marks And Spencer", 900, null]]],
    ["250 for milk and bread and 500 for petrol", [["Milk And Bread", 250, null], ["Petrol", 500, null]]],
    ["withdrew 2000 from ATM then paid 150 to auto by cash", [["withdrawal", 2000, null], ["Auto", 150, null, CASH]]],
    ["received 500 from Ravi and 300 from Asha", [["Ravi", 500, null], ["Asha", 300, null]]],
    ["120 for tea and 80 for lunch, both in cash", [["Tea", 120, null, CASH], ["Lunch", 80, null, CASH]]],
    ["paid Rs. 1,200 for dinner. My share is 400. Then Rs. 90 for auto.", [["Dinner", 1200, null], ["Auto", 90, null]]],
    // still one record
    ["bought 2 coffees and 3 teas for 120", [["2 Coffees And 3 Teas", 120, null]]],
    ["I spent two hundred and fifty rupees on Swiggy yesterday", [["Swiggy", 250, Y]]],
    ["1200 for dinner and my share is 400", [["Dinner", 1200, null]]],
    ["paid 500 for food and drinks", [["Food And Drinks", 500, null]]],
    ["I went to DMart and spent 900", [["Dmart", 900, null]]],
  ])("%s", (s, want) => expect(all(s)).toEqual(want));
  it("keeps each record's own share and kind", () => {
    const [a, b] = parseEntries(d, "1200 for dinner, my share is 400, and received 300 from Ravi", T);
    expect(a.share).toEqual({ value: "400", unit: "rupees" });
    expect(b).toMatchObject({ kind: "income", amount: 300_00, merchant: "Ravi" });
    expect(parseEntries(d, "received 500 from Ravi and 300 from Asha", T).map((x) => x.kind)).toEqual(["income", "income"]);
  });
  it.each([
    "I spent 250 rupees on Swiggy yesterday", "bought milk for 60 rupees in cash", "2 coffees 120 at Third Wave", "Uber 340 on 12th December", "movie tickets 900 split between 3",
    "transferred 5000 from HDFC to ICICI", "paid credit card bill 8000 from HDFC", "20 dollars on Netflix", "hello there", "spent 250 at 7 eleven on 5 December", "I paid 1200 rupees for dinner, my share is 400",
  ])("one record stays the same: %s", (s) => { const r = parseEntries(d, s, T); expect(r).toHaveLength(1); expect(r[0]).toEqual(parseEntry(d, s, T)); });
});
