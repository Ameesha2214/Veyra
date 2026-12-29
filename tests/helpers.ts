import { blankTx, starterOps } from "@/lib/actions";
import { emptyData, type Data, type Tx } from "@/lib/types";
import { applyOps, stableId } from "@/lib/util";

export const U = "00000000-0000-4000-8000-0000000000aa";
export const start = (): Data => applyOps(emptyData(), starterOps(U));
export const cat = (key: string) => stableId(U, "category", key);
export const BANK = stableId(U, "bank"), CASH = stableId(U, "cash");
export const tx = (p: Partial<Tx> & { amount: number; date: string }): Tx =>
  blankTx(U, { account_id: BANK, kind: "expense", merchant: "Shop", ...p });
export const withTx = (d: Data, ...rows: Tx[]) => applyOps(d, [{ table: "transactions", type: "upsert", rows }]);
