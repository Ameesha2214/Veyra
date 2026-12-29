import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { TABLES, emptyData, type Data, type Op } from "./types";
import { applyOps } from "./util";

export interface Backend {
  mode: "device" | "cloud";
  uid: string;
  email: string | null;
  load(): Promise<Data>;
  push(ops: Op[]): Promise<void>;
  deleteRecords(): Promise<void>;
  deleteAccount(): Promise<void>;
  signOut(): Promise<void>;
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const supabase: SupabaseClient | null = url && key ? createClient(url, key) : null;

/** Everything except budgets, categories and settings. */
export const RECORD_TABLES = ["transactions", "matches", "imports", "alerts", "bills", "rules", "cash_counts", "suggestions"] as const;

/** Set once an account is deleted, so the next screen can say so. Forgotten on reload or sign-in. */
export const farewell = { shown: false };

const KEY = "veyra:data";
export const deviceBackend: Backend = {
  mode: "device", uid: "00000000-0000-4000-8000-000000000001", email: null,
  async load() {
    const s = localStorage.getItem(KEY);
    return s ? { ...emptyData(), ...JSON.parse(s) } : emptyData();
  },
  async push(ops) { localStorage.setItem(KEY, JSON.stringify(applyOps(await this.load(), ops))); },
  async deleteRecords() {
    const d = await this.load();
    for (const t of RECORD_TABLES) (d as unknown as Record<string, unknown[]>)[t] = [];
    d.accounts = d.accounts.map((a) => ({ ...a, balance: null, balance_on: null }));
    localStorage.setItem(KEY, JSON.stringify(d));
  },
  async deleteAccount() { localStorage.removeItem(KEY); farewell.shown = true; },
  async signOut() {},
};

export function cloudBackend(sb: SupabaseClient, uid: string, email: string | null): Backend {
  const ok = <T,>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
  return {
    mode: "cloud", uid, email,
    async load() {
      const out = emptyData() as unknown as Record<string, unknown[]>;
      await Promise.all(TABLES.map(async (t) => {
        for (let from = 0; ; from += 1000) {
          const rows = ok(await sb.from(t).select("*").order("id").range(from, from + 999)) as unknown[];
          out[t].push(...rows);
          if (rows.length < 1000) break;
        }
      }));
      return out as unknown as Data;
    },
    async push(ops) { ok(await sb.rpc("apply_ops", { ops })); },
    async deleteRecords() { ok(await sb.rpc("delete_my_records")); },
    async deleteAccount() { ok(await sb.rpc("delete_my_account")); farewell.shown = true; await sb.auth.signOut({ scope: "local" }); },
    async signOut() { await sb.auth.signOut(); },
  };
}
