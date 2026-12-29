import type { Data } from "./types";
import { spendOf } from "./engine";

/** Text that starts like a formula is prefixed so a spreadsheet shows it instead of running it. */
const cell = (v: string | number) => {
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(d: Data): string {
  const cat = new Map(d.categories.map((c) => [c.id, c.name])), acc = new Map(d.accounts.map((a) => [a.id, a.name]));
  const head = ["Date", "Time", "Merchant", "Category", "Account", "Type", "Status", "Money in or out", "Currency", "Amount", "My share", "Counted as spending", "Seen in", "Reference", "Note", "Needs review"];
  const rows = [...d.transactions].sort((a, b) => (a.date < b.date ? -1 : 1)).map((t) => [
    t.date, t.time ?? "", t.merchant, (t.category_id && cat.get(t.category_id)) || "Uncategorized", acc.get(t.account_id) ?? "", t.kind, t.status, t.direction,
    t.currency, (t.amount / 100).toFixed(2), t.my_share === null ? "" : (t.my_share / 100).toFixed(2), Number((spendOf(t) / 100).toFixed(2)),
    t.seen_in.join(" + "), t.ref ?? "", t.note, t.review ? "yes" : "no",
  ]);
  return "\uFEFF" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
