import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { parseHdfc, type Item } from "@/lib/hdfc";
import { answerTransfer, importOps, resolveMatch, statementTxs } from "@/lib/actions";
import { plan, toOps } from "@/lib/reconcile";
import { cashInHand, monthSummary, reviewItems } from "@/lib/engine";
import { applyOps } from "@/lib/util";
import type { Account, Data } from "@/lib/types";
import { BANK, U, cat, start, tx, withTx } from "./helpers";
import { RAW, makePdf } from "./makePdf";

async function items(buf: Buffer, password?: string): Promise<Item[][]> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), password, verbosity: 0 }).promise;
  return Promise.all(Array.from({ length: doc.numPages }, async (_, i) => {
    const p = await doc.getPage(i + 1), h = p.getViewport({ scale: 1 }).height;
    return (await p.getTextContent()).items.flatMap((x) => ("str" in x ? [{ s: x.str, x: x.transform[4], y: h - x.transform[5], w: x.width }] : []));
  }));
}
const read = async (rows = RAW, o = {}) => parseHdfc(await items(await makePdf(rows, o)));
const acc = (d: Data, id = BANK): Account => d.accounts.find((a) => a.id === id)!;
async function upload(d: Data, rows = RAW, o = {}, id = BANK) {
  const s = await read(rows, o), a = acc(d, id);
  return applyOps(d, importOps(d, U, s, a, plan(d, statementTxs(d, U, s, a).map((x) => x.tx)), "s.pdf"));
}
const spent = (d: Data) => monthSummary(d, "2026-11").spent;
// rent + groceries + 2 chai + EMI + unknown shop; the Swiggy order and its refund cancel out
const EXPECTED = (18000 + 1240 + 40 + 40 + 2500 + 650) * 100;

describe("HDFC statement", () => {
  it("reads every row, across pages and wrapped lines, and proves the totals", async () => {
    const s = await read();
    expect(s.rows).toHaveLength(RAW.length);
    expect(s).toMatchObject({ warnings: [], broken: [], from: "2026-11-01", to: "2026-11-30", account_last4: "6789", holder: "ANANYA R SHARMA" });
    expect(s.rows.every((r) => !r.problem)).toBe(true);
    expect(s.rows[2]).toMatchObject({ amount: 412_50, dir: "out", date: "2026-11-03", narration: "UPI-SWIGGY-SWIGGY@YBL-YESB0YBLUPI-630712345002-ORDER" });
    expect(s.rows[0].dir).toBe("in");
  });
  it("warns when the file is cut short, and explains the wrong bank", async () => {
    expect((await read(RAW, { summary: false })).warnings[0]).toMatch(/incomplete/);
    expect(() => parseHdfc([[{ s: "ICICI BANK", x: 0, y: 0, w: 9 }]])).toThrow(/HDFC/);
    expect(() => parseHdfc([[]])).toThrow(/scan/);
  });
  it("needs the password for a locked file", async () => {
    const buf = await makePdf(RAW, { password: "secret" });
    await expect(items(buf)).rejects.toMatchObject({ name: "PasswordException" });
    expect(parseHdfc(await items(buf, "secret")).rows).toHaveLength(RAW.length);
  });
});

describe("importing", () => {
  it("counts each kind correctly and links the refund", async () => {
    const d = await upload(start());
    expect(spent(d)).toBe(EXPECTED);
    expect(cashInHand(d)).toBe(5000_00);
    const refund = d.transactions.find((t) => t.kind === "refund")!;
    expect(d.transactions.find((t) => t.id === refund.refund_of)!.merchant).toBe("Swiggy");
    expect(d.transactions.find((t) => t.merchant === "Ramesh Kumar")!.category_id).toBe(cat("rent"));
    expect(d.transactions.filter((t) => t.kind === "card_bill")).toHaveLength(1);
    expect(reviewItems(d)).toHaveLength(1); // the unknown shop
  });
  it("leaves the total unchanged when uploaded twice, or when periods overlap", async () => {
    const once = await upload(start()), twice = await upload(once);
    expect(twice.transactions).toHaveLength(once.transactions.length);
    expect(spent(twice)).toBe(EXPECTED);
    const more = [...RAW, { d: "28/11/26", n: ["UPI-ZEPTO-ZEPTO@YBL-YESB0YBLUPI-633212345006-UPI"], ref: "0000633212345006", out: 200 }];
    expect(spent(await upload(twice, more))).toBe(EXPECTED + 200_00);
  });
  it("merges what the user already typed in", async () => {
    let d = withTx(start(), tx({ amount: 1240_00, date: "2026-11-05", merchant: "Bigbasket", category_id: cat("friends") }), tx({ amount: 5000_00, date: "2026-11-04", kind: "withdrawal", merchant: "Cash withdrawal" }));
    d = await upload(d);
    expect(spent(d)).toBe(EXPECTED);
    expect(cashInHand(d)).toBe(5000_00);
    const t = d.transactions.find((x) => x.merchant === "Bigbasket")!;
    expect(t.category_id).toBe(cat("friends"));
    expect(t.seen_in).toEqual(["manual", "statement"]);
    expect(spent(await upload(d))).toBe(EXPECTED);
  });
  it("asks when amounts differ and counts the payment once meanwhile", async () => {
    let d = await upload(withTx(start(), tx({ amount: 1200_00, date: "2026-11-05", merchant: "Bigbasket" })));
    expect(d.matches).toHaveLength(1);
    expect(spent(d)).toBe(EXPECTED - 40_00);
    expect((await upload(d)).matches).toHaveLength(1);
    d = applyOps(d, resolveMatch(d, d.matches[0], "incoming"));
    expect(spent(d)).toBe(EXPECTED);
    expect(spent(await upload(d))).toBe(EXPECTED);
  });
  it("asks about a transfer between own accounts, and stops counting it once confirmed", async () => {
    const other = { ...acc(start()), id: "11111111-1111-4111-8111-111111111111", name: "SBI" };
    let d = withTx(applyOps(start(), [{ table: "accounts", type: "upsert", rows: [other] }]), tx({ amount: 650_00, date: "2026-11-20", kind: "income", merchant: "From HDFC", account_id: other.id }));
    d = await upload(d);
    const t = d.transactions.find((x) => x.review === "transfer")!;
    expect(t.merchant).toBe("Sharma Stores");
    d = applyOps(d, answerTransfer(d, t, true));
    expect(spent(d)).toBe(EXPECTED - 650_00);
  });
  it("keeps two equal manual entries apart from one statement row", () => {
    const d = withTx(start(), tx({ id: "a", amount: 100, date: "2026-11-05" }));
    const p = plan(d, [tx({ id: "b", amount: 100, date: "2026-11-05", source: "statement" }), tx({ id: "c", amount: 100, date: "2026-11-05", source: "statement" })]);
    expect(p.map((x) => x.verdict)).toEqual(["merge", "new"]);
    expect(applyOps(d, toOps(d, p)).transactions).toHaveLength(2);
  });
});
