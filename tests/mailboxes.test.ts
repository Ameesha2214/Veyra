import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { answerTransfer, starterOps, upsert } from "@/lib/actions";
import { monthSummary, reviewItems } from "@/lib/engine";
import { claimAccount, ingestMails, parseMail, type Mail } from "@/lib/gmail";
import { applyOps } from "@/lib/util";
import type { Account, Data, Op } from "@/lib/types";
import { BANK, U, start } from "./helpers";

const run = (d: Data, ops: Op[]) => applyOps(d, ops), spent = (d: Data) => monthSummary(d, "2026-12").spent;
const base = start().accounts.find((a) => a.id === BANK)!;
const acc = (n: number, name: string, last4: string | null, kind: Account["kind"] = "bank"): Account => ({ ...base, id: `${n}`.repeat(8) + "-1111-4111-8111-111111111111", name, last4, kind });
const world = (...a: Account[]): Data => ({ ...start(), accounts: [...start().accounts.filter((x) => x.kind === "cash"), ...a] });
const HDFC = "HDFC Bank <alerts@hdfcbank.net>", ICICI = "ICICI Bank <credit_cards@icici.bank.in>", UNION = "Union Bank <alerts@unionbankofindia.bank.in>";
const mail = (text: string, from: string, id = "m", mid?: string): Mail => ({ id, from, subject: "Alert", text, date: new Date(2026, 11, 12, 10), mid });
const paid = (n: number, acct: string, who = "SWIGGY", ref = "634612345002") => `Rs.${n}.00 has been debited from account ${acct} to VPA a@ybl ${who} on 12-12-26. reference number is ${ref}.`;
const got = (d: Data, m: Mail[], linked: string[] = []) => { const r = ingestMails(d, U, m, linked); return { ...r, d: run(d, r.ops) }; };
const hdfc = acc(1, "HDFC Bank", "1234"), icici = acc(2, "ICICI Bank", "4321");

describe("several bank accounts", () => {
  it("files each bank's alert under its own account", () => {
    const { d } = got(world(hdfc, icici), [mail(paid(100, "1234"), HDFC, "a"), mail(paid(200, "4321", "ZOMATO", "734612345002"), ICICI, "b")]);
    expect(d.transactions.map((t) => [t.account_id, t.amount, t.held])).toEqual([[hdfc.id, 100_00, false], [icici.id, 200_00, false]]);
  });
  it("tells apart two banks that share the same last four digits", () => {
    const twin = { ...icici, last4: "1234" };
    expect(parseMail(world(hdfc, twin), U, mail(paid(100, "1234"), ICICI)).tx!.account_id).toBe(twin.id);
    const r = parseMail(world(hdfc), U, mail(paid(100, "1234"), ICICI));
    expect(r.tx!.held).toBe(true); expect(r.unknown).toMatchObject({ bank: "ICICI Bank", last4: "1234" });
  });
  it("uses the linked account when an email names no number, and holds it when unclear", () => {
    const text = "Rs.100.00 has been debited to VPA a@ybl SWIGGY on 12-12-26.", a = acc(1, "Salary", null), b = acc(2, "Savings", null);
    expect(parseMail(world(a, b), U, mail(text, HDFC), [b.id]).tx).toMatchObject({ account_id: b.id, held: false });
    expect(parseMail(world(a, b), U, mail(text, HDFC)).tx!.held).toBe(true);
    expect(parseMail(world(a, b), U, mail(text, HDFC), [a.id, b.id]).tx!.held).toBe(true);
  });
  it("does not take a debit card's digits for an account", () => {
    const r = parseMail(world(hdfc, icici), U, mail("Rs.100.00 was spent on your debit card ending 9999 at AMAZON on 12-12-26.", HDFC));
    expect(r.unknown).toBeUndefined(); expect(r.tx!.account_id).toBe(hdfc.id);
  });
  it("trusts .bank.in addresses and no look-alikes", () => {
    const union = acc(3, "Union Bank of India", "7777");
    expect(parseMail(world(union), U, mail(paid(5, "7777"), UNION)).tx!.held).toBe(false);
    for (const from of ["X <a@icici.bank.in.evil.com>", "X <a@fakebank.in>", "X <a@evilhdfcbank.net>", "\"a@icici.bank.in\" <x@evil.com>"])
      expect(parseMail(world(hdfc), U, mail(paid(5, "1234"), from)).tx!.held).toBe(true);
  });
  it("keeps an unknown account's payments out of totals until the user says it is theirs", () => {
    const r = got(world(hdfc), [mail(paid(200, "4321"), ICICI, "a"), mail(paid(50, "4321", "ZZYX", "734612345002"), ICICI, "b")]);
    expect(spent(r.d)).toBe(0); expect(r.unknown).toHaveLength(1); expect(r.unknown[0].tx_ids).toHaveLength(2);
    const d = run(r.d, claimAccount(r.d, U, r.unknown[0], null)), added = d.accounts.find((a) => a.last4 === "4321")!;
    expect(added).toMatchObject({ name: "ICICI Bank", kind: "bank" });
    expect(d.transactions.every((t) => t.account_id === added.id && !t.held)).toBe(true);
    expect(spent(d)).toBe(250_00);
    expect(reviewItems(d)).toHaveLength(1); // the shop without a category
  });
  it("can give the digits to an account the user already added", () => {
    const mine = acc(2, "Salary account", null), r = got(world(hdfc, mine), [mail(paid(200, "4321"), ICICI)]);
    const d = run(r.d, claimAccount(r.d, U, r.unknown[0], mine));
    expect(d.accounts.filter((a) => a.kind !== "cash")).toHaveLength(2);
    expect(d.accounts.find((a) => a.id === mine.id)!.last4).toBe("4321");
  });
  it("spots a transfer once the second account is known, and never loses a held one", () => {
    const r = got(world(hdfc), [mail(paid(5000, "1234", "ANANYA"), HDFC, "a"), mail("Rs.5000.00 is credited to your account 4321 by VPA x@ybl ANANYA on 12-12-26.", ICICI, "b")]);
    const d = run(r.d, claimAccount(r.d, U, r.unknown[0], null)), t = d.transactions.find((x) => x.review === "transfer")!;
    expect(t).toBeDefined();
    expect(spent(run(d, answerTransfer(d, t, true)))).toBe(0);
    const no = run(d, answerTransfer(d, { ...t, held: true }, false));
    expect(no.transactions.find((x) => x.id === t.id)!.review).toBe("email");
  });
});

describe("several Gmail addresses", () => {
  it("counts one payment once when both addresses get the alert", () => {
    const one = got(world(hdfc), [mail(paid(100, "1234"), HDFC, "a", "<x@bank>")]);
    expect(got(one.d, [mail(paid(100, "1234"), HDFC, "other-id", "<x@bank>")]).d.transactions).toHaveLength(1);
    expect(got(one.d, [mail(paid(100, "1234"), HDFC, "other-id", "<y@bank>")]).d.transactions).toHaveLength(1); // same reference number
  });
});

describe("database", () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  it("the change for existing databases is repeatable, keeps records, and keeps addresses private", async () => {
    const db = new PGlite();
    await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      grant usage on schema auth, public to anon, authenticated; insert into auth.users(id) values ('${A}'), ('${B}');`);
    const schema = readFileSync("supabase/schema.sql", "utf8");
    // The schema as it was before this change
    const old = schema.replace(/create table mailboxes \([\s\S]*?\n\);\n/, "").replaceAll("'mailboxes',", "");
    expect(old).not.toMatch(/mailboxes/);
    await db.exec(old);
    const as = async <T,>(uid: string, fn: () => Promise<T>) => { await db.query("select set_config('test.uid', $1, false)", [uid]); await db.exec("set role authenticated"); try { return await fn(); } finally { await db.exec("reset role"); } };
    const push = (uid: string, ops: Op[]) => as(uid, () => db.query("select apply_ops($1::jsonb)", [JSON.stringify(ops)]));
    await push(A, starterOps(A));
    const change = readFileSync("supabase/changes/2026-12-29-mailboxes.sql", "utf8");
    await db.exec(change); await db.exec(change);
    const box = { id: "33333333-3333-4333-8333-333333333333", user_id: A, created_at: "2026-12-29T00:00:00Z", email: "a@gmail.com", account_ids: [BANK], allowed_at: "2026-12-29T00:00:00Z", synced_at: null };
    await push(A, [upsert("mailboxes", [box])]); await push(A, [upsert("mailboxes", [{ ...box, allowed_at: null }])]);
    const rows = (uid: string, t: string) => as(uid, async () => (await db.query<Record<string, unknown>>(`select * from ${t}`)).rows);
    expect(await rows(A, "mailboxes")).toMatchObject([{ email: "a@gmail.com", account_ids: [BANK], allowed_at: null }]);
    expect(await rows(A, "accounts")).toHaveLength(2);
    expect(await rows(B, "mailboxes")).toHaveLength(0);
    await expect(push(B, [upsert("mailboxes", [{ ...box, id: "44444444-4444-4444-8444-444444444444" }])])).rejects.toThrow(/row-level security/);
    await expect(db.exec("set role anon; select * from mailboxes")).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
    await as(A, () => db.query("select delete_my_account()"));
    expect((await db.query("select * from mailboxes")).rows).toHaveLength(0);
  }, 60_000);
});
