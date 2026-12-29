import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { saveBudget, upsert } from "@/lib/actions";
import { dueAlerts } from "@/lib/engine";
import { budgetAdvice } from "@/lib/insights";
import { alertText, openAlerts } from "@/lib/notices";
import type { Data } from "@/lib/types";
import { applyOps } from "@/lib/util";
import { U, cat, start, tx, withTx } from "./helpers";

const NOW = new Date(2026, 11, 20, 12), T = "2026-12-20", M = "2026-12";
const plan = (l: Record<string, number>) => applyOps(start(), saveBudget(start(), U, M, Object.fromEntries(Object.entries(l).map(([k, v]) => [cat(k), v])), new Date(2026, 11, 1)));
const buy = (d: Data, key: string | null, amount: number, merchant = "Shop", date = "2026-12-10") => withTx(d, tx({ amount, date, merchant, category_id: key && cat(key) }));
const raise = (d: Data) => applyOps(d, [upsert("alerts", dueAlerts(d, NOW))]);

describe("notifications", () => {
  it("warns about the whole month even when no single category is over", () => {
    const d = raise(buy(buy(plan({ groceries: 1000_00 }), "groceries", 600_00), "shopping", 500_00));
    expect(openAlerts(d).map((a) => alertText(d, a))).toEqual(["You are ₹100 over your whole December 2026 budget"]);
  });
  it("does not say the same thing twice when one category is the whole budget", () => {
    expect(openAlerts(raise(buy(plan({ groceries: 1000_00 }), "groceries", 1200_00)))).toHaveLength(1);
  });
  it("keeps each one until it is deleted, and a deleted one does not come back", () => {
    let d = raise(buy(plan({ groceries: 1000_00, shopping: 5000_00 }), "groceries", 750_00));
    d = raise(buy(d, "groceries", 400_00));
    expect(openAlerts(d).map((a) => a.threshold).sort()).toEqual([100, 70]);
    d = applyOps(d, [upsert("alerts", [{ ...openAlerts(d)[0], dismissed_at: NOW.toISOString() }])]);
    expect(openAlerts(d)).toHaveLength(1);
    expect(dueAlerts(d, NOW)).toHaveLength(0);
  });
  it("stays quiet when muted", () => {
    const d = buy(buy(plan({ groceries: 1000_00 }), "groceries", 600_00), "shopping", 500_00);
    expect(dueAlerts({ ...d, settings: [{ ...d.settings[0], mute_all: true }] }, NOW)).toHaveLength(0);
  });
});

describe("ways to cut down", () => {
  it("says nothing while limits are far off", () => expect(budgetAdvice(buy(plan({ groceries: 1000_00 }), "groceries", 500_00), T)).toEqual([]));
  it("gives a daily amount and the shop to cut when a limit is close", () => {
    const d = buy(buy(plan({ food_delivery: 1000_00, groceries: 9000_00 }), "food_delivery", 500_00, "Swiggy"), "food_delivery", 260_00, "Swiggy", "2026-12-12");
    const [a, ...rest] = budgetAdvice(d, T);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ title: "Food delivery has ₹240 left", over: false });
    expect(a.steps).toEqual(["Keep to about ₹20 a day for the last 12 days of the month.", "Cut down on Swiggy first: 2 payments, ₹760 in all. Skipping one keeps at least ₹260."]);
  });
  it("names a category that can cover an overspend", () => {
    const d = buy(plan({ food_delivery: 1000_00, eating_out: 2000_00 }), "food_delivery", 1300_00, "Zomato");
    expect(budgetAdvice(d, T)[0].steps.at(-1)).toBe("To balance it, spend ₹300 less on Eating out, which still has ₹2,000.");
  });
  it("points at categories without a limit when the whole month is over", () => {
    const d = buy(buy(plan({ groceries: 1000_00 }), "groceries", 600_00), "shopping", 500_00);
    const a = budgetAdvice(d, T);
    expect(a.map((x) => x.key)).toEqual(["month"]);
    expect(a[0].steps.join(" ")).toContain("₹500 went to categories with no limit: Shopping.");
  });
  it("never suggests putting off health costs", () => {
    const steps = budgetAdvice(buy(plan({ health: 1000_00, shopping: 9000_00 }), "health", 1500_00, "Apollo"), T)[0].steps;
    expect(steps).toEqual(["Do not put off care or medicine. Cut back somewhere else instead.", "To balance it, spend ₹500 less on Shopping, which still has ₹9,000."]);
  });
  it("never suggests cutting a planned cost that is within its limit", () => expect(budgetAdvice(buy(plan({ rent: 18000_00, groceries: 9000_00 }), "rent", 18000_00), T).map((a) => a.key)).toEqual([]));
});

it("upgrades an older database without losing alerts", async () => {
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key, created_at timestamptz default now()); create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$; grant usage on schema auth, public to anon, authenticated;");
  await db.exec(readFileSync("supabase/schema.sql", "utf8"));
  await db.exec(`alter table alerts drop column dismissed_at; alter table alerts alter column category_id set not null; insert into auth.users(id) values ('${U}'); select set_config('test.uid','${U}',false);`);
  const push = async (o: unknown) => { await db.exec("set role authenticated"); try { await db.query("select apply_ops($1::jsonb)", [JSON.stringify(o)]); } finally { await db.exec("reset role"); } };
  const first = start();
  const d = raise(buy(buy(plan({ groceries: 1000_00 }), "groceries", 800_00), "shopping", 500_00));
  const byCat = d.alerts.filter((a) => a.category_id), month = d.alerts.filter((a) => !a.category_id);
  await push([upsert("settings", first.settings), upsert("accounts", first.accounts), upsert("categories", first.categories), upsert("alerts", byCat)]);
  const sql = readFileSync("supabase/changes/2026-12-29-notifications.sql", "utf8");
  await db.exec(sql); await db.exec(sql);
  await push([upsert("alerts", [...month, ...byCat.map((a) => ({ ...a, dismissed_at: NOW.toISOString() }))])]);
  const { rows } = await db.query<{ n: number; gone: number; whole: number }>("select count(*)::int n, count(dismissed_at)::int gone, count(*) filter (where category_id is null)::int whole from alerts");
  expect(rows[0]).toEqual({ n: d.alerts.length, gone: byCat.length, whole: month.length });
  expect(month.length).toBeGreaterThan(0);
}, 20000);
