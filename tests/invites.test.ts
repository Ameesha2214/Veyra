import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

let db: PGlite;
const as = async <T,>(role: string, fn: () => Promise<T>) => { await db.exec(`set role ${role}`); try { return await fn(); } finally { await db.exec("reset role"); } };
const ask = (email: string | null) => as("supabase_auth_admin", async () =>
  (await db.query<{ r: { error?: { http_code: number; message: string } } }>("select only_invited_testers($1::jsonb) r", [JSON.stringify({ user: { email } })])).rows[0].r);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role supabase_auth_admin;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  const sql = readFileSync("supabase/changes/2026-12-29-invited-testers.sql", "utf8");
  await db.exec(sql); await db.exec(sql);
  await db.exec("insert into invited_testers (email) values ('  Asha.Rao@Example.COM ')");
}, 60_000);

describe("invite list", () => {
  it.each(["asha.rao@example.com", "ASHA.RAO@EXAMPLE.COM", " asha.rao@example.com\t", "asha.rao @example.com"])("lets in %j", async (e) => expect(await ask(e)).toEqual({}));
  it.each(["other@example.com", "asha.rao@example.com.evil.com", "xasha.rao@example.com", "%", "", null])("refuses %j", async (e) =>
    expect((await ask(e)).error).toEqual({ http_code: 403, message: "Veyra is open to invited testers only for now." }));
  it("keeps one entry however it is typed", async () => {
    await db.exec("insert into invited_testers (email) values ('ASHA.rao@example.com') on conflict do nothing");
    expect((await db.query("select email from invited_testers")).rows).toEqual([{ email: "asha.rao@example.com" }]);
  });
  it("cannot be read, changed or called by visitors or signed-in users", async () => {
    for (const role of ["anon", "authenticated"]) for (const q of ["select * from invited_testers", "insert into invited_testers (email) values ('a@b.co')", "delete from invited_testers", "select only_invited_testers('{}')"])
      await expect(as(role, () => db.query(q)), `${role}: ${q}`).rejects.toThrow(/permission denied/);
  });
  it("cannot be changed by the sign-up service either", async () => { await expect(as("supabase_auth_admin", () => db.query("delete from invited_testers"))).rejects.toThrow(/permission denied/); });
});
