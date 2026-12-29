import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { deleteTxs, saveBudget, starterOps } from "@/lib/actions";
import { dueAlerts } from "@/lib/engine";
import { TABLES, emptyData, type Data, type Op } from "@/lib/types";
import { applyOps, stableId } from "@/lib/util";
import { blankTx } from "@/lib/actions";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let db: PGlite;
const as = async <T,>(uid: string | null, fn: () => Promise<T>): Promise<T> => {
  await db.query("select set_config('test.uid', $1, false)", [uid ?? ""]);
  await db.exec(`set role ${uid ? "authenticated" : "anon"}`);
  try { return await fn(); } finally { await db.exec("reset role"); }
};
const push = (uid: string, ops: Op[]) => as(uid, () => db.query("select apply_ops($1::jsonb)", [JSON.stringify(ops)]));
const count = async (uid: string | null, t: string) => as(uid, async () => (await db.query<{ n: number }>(`select count(*)::int n from ${t}`)).rows[0].n);
const NOW = new Date(2026, 11, 16, 12);

function sample(uid: string): { ops: Op[]; data: Data; txId: string } {
  let data = applyOps(emptyData(), starterOps(uid));
  const cat = stableId(uid, "category", "groceries");
  const buy = blankTx(uid, { account_id: stableId(uid, "bank"), date: "2026-12-10", amount: 950_00, kind: "expense", merchant: "Dmart", category_id: cat });
  const refund = blankTx(uid, { account_id: stableId(uid, "bank"), date: "2026-12-11", amount: 10_00, kind: "refund", merchant: "Dmart", refund_of: buy.id });
  const ops: Op[] = [...starterOps(uid)];
  const add = (o: Op[]) => { ops.push(...o); data = applyOps(data, o); };
  add(saveBudget(data, uid, "2026-12", { [cat]: 1000_00 }, NOW));
  add([{ table: "transactions", type: "upsert", rows: [refund, buy] }]);
  add([{ table: "alerts", type: "upsert", rows: dueAlerts(data, NOW) }]);
  return { ops, data, txId: buy.id };
}

beforeAll(async () => {
  db = new PGlite();
  // The parts of Supabase the schema relies on
  await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    insert into auth.users(id) values ('${A}'), ('${B}');`);
  await db.exec(readFileSync("supabase/schema.sql", "utf8"));
}, 60_000);

describe("database", () => {
  it("saves everything the app sends, and repeats are harmless", async () => {
    const a = sample(A);
    await push(A, a.ops); await push(A, a.ops);
    for (const t of ["transactions", "budgets", "alerts", "categories"] as const) expect(await count(A, t)).toBe(a.data[t].length);
    const row = await as(A, async () => (await db.query<{ methods: string[]; amount: number }>("select amount from transactions where merchant='Dmart' order by amount desc")).rows[0]);
    expect(Number(row.amount)).toBe(950_00);
  });
  it("never shows one user's records to another, or to visitors", async () => {
    await push(B, sample(B).ops);
    for (const t of TABLES) {
      const owners = await as(B, async () => (await db.query<{ user_id: string }>(`select distinct user_id from ${t}`)).rows);
      expect(owners.every((r) => r.user_id === B)).toBe(true);
      await expect(count(null, t)).rejects.toThrow(/permission denied/);
    }
  });
  it("blocks writing, changing or deleting someone else's rows", async () => {
    const a = sample(A);
    await expect(push(B, a.ops)).rejects.toThrow(/row-level security/);
    const id = (await as(A, () => db.query<{ id: string }>("select id from transactions limit 1"))).rows[0].id;
    const before = await count(A, "transactions");
    await push(B, [{ table: "transactions", type: "delete", ids: [id] }]);
    expect(await count(A, "transactions")).toBe(before);
    await expect(push(A, [{ table: "users", type: "delete", ids: [] } as unknown as Op])).rejects.toThrow(/Unknown table/);
  });
  it("saves all of an action or none of it", async () => {
    const good = blankTx(A, { account_id: stableId(A, "bank"), date: "2026-12-10", amount: 5, kind: "expense", merchant: "x" });
    const before = await count(A, "transactions");
    await expect(push(A, [{ table: "transactions", type: "upsert", rows: [good] }, { table: "transactions", type: "upsert", rows: [{ ...good, id: B, amount: -1 }] }])).rejects.toThrow();
    expect(await count(A, "transactions")).toBe(before);
  });
  it("does not let a second device reset a sent email", async () => {
    await as(A, () => db.query("update alerts set emailed_at = now()"));
    await push(A, [{ table: "alerts", type: "upsert", rows: sample(A).data.alerts }]);
    expect((await as(A, () => db.query("select 1 from alerts where emailed_at is null"))).rows).toHaveLength(0);
  });
  it("runs the metrics", async () => { await db.exec(readFileSync("supabase/metrics.sql", "utf8")); });
  it("deletes records, then the account, for the caller only", async () => {
    const d = sample(A);
    await push(A, deleteTxs(d.data, [d.txId]));
    await as(A, () => db.query("select delete_my_records()"));
    expect(await count(A, "transactions")).toBe(0);
    expect(await count(A, "budgets")).toBe(1);
    await as(A, () => db.query("select delete_my_account()"));
    for (const t of TABLES) expect((await db.query(`select 1 from ${t} where user_id = '${A}'`)).rows).toHaveLength(0);
    expect(await count(B, "transactions")).toBe(2);
    await expect(as(null, () => db.query("select delete_my_account()"))).rejects.toThrow(/permission denied/);
  });
});
