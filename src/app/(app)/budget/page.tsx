"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Advice } from "@/components/Advice";
import { Mic } from "@/components/Mic";
import { PeriodPicker, UnitSwitch } from "@/components/PeriodPicker";
import { Pie } from "@/components/Pie";
import { Field, leftText } from "@/components/ui";
import { addCategory, saveBudget, upsert } from "@/lib/actions";
import { monthSummary, monthVerdict } from "@/lib/engine";
import type { Period, Unit } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import { fmt, fmtMonth, monthOf, parseAmountOrZero, toInput } from "@/lib/util";

export default function BudgetPage() {
  const { data, today } = useVeyra();
  const [period, setPeriod] = useState<Period>({ month: monthOf(today), day: null }), [unit, setUnit] = useState<Unit>("month");
  const month = period.month, now = monthOf(today);
  return (
    <div className="stack">
      <div className="row between"><h1>{fmtMonth(month)} budget</h1><PeriodPicker value={period} onChange={(p) => { setPeriod(p); if (p.day) setUnit("week"); }} /></div>
      {month === now && <Advice />}
      <section className="sheet stack"><div className="row between"><h2>Where your money went</h2><UnitSwitch unit={unit} onChange={setUnit} /></div><Pie period={period} unit={unit} /></section>
      <div className={month === now ? "cols" : ""}>
        {month === now && <Limits key={data.budgets.filter((b) => b.month === month).map((b) => b.current_amount).join()} month={month} />}
        <Compare month={month} />
      </div>
    </div>
  );
}

function Limits({ month }: { month: string }) {
  const { data, uid, commit, say } = useVeyra();
  const router = useRouter();
  const plan = data.month_plans.find((p) => p.month === month);
  const cats = data.categories.filter((c) => !c.archived);
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(data.budgets.filter((b) => b.month === month).map((b) => [b.category_id, b.current_amount ? toInput(b.current_amount) : ""])));
  const [name, setName] = useState(""), [error, setError] = useState("");
  const parsed = cats.map((c) => [c.id, (v[c.id] ?? "").trim() ? parseAmountOrZero(v[c.id]) : 0] as const);
  const total = parsed.reduce((s, [, a]) => s + (a ?? 0), 0);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (parsed.some(([, a]) => a === null)) return setError("Some limits are not valid amounts. Use numbers such as 5000.");
    if (!plan && total === 0) return setError("Set a limit for at least one category.");
    commit(saveBudget(data, uid, month, Object.fromEntries(parsed as [string, number][]), new Date()));
    say(plan ? "Budget updated." : "Budget set.");
    if (!plan) router.push("/");
  }
  function add() {
    const n = name.trim();
    if (!n) return;
    if (cats.some((c) => c.name.toLowerCase() === n.toLowerCase())) return setError(`You already have a category called ${n}.`);
    commit(addCategory(uid, n).ops); setName(""); setError("");
  }
  return (
    <form className="sheet stack" onSubmit={submit}>
      <div className="tight"><h2>Monthly limits</h2><p className="soft">{plan ? (plan.copied && !plan.confirmed_at ? "Copied from last month. Save to confirm them." : "Changes apply to what is left. Your original budget is kept for comparison.") : "Fill in only the categories you want to watch."}</p></div>
      <div className="tight">{cats.map((c) => <div key={c.id} className="limit spoken">
        <span><label htmlFor={c.id}>{c.name}</label><br /><label className="small soft" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" style={{ width: 16, height: 16 }} checked={c.is_planned} onChange={() => commit([upsert("categories", [{ ...c, is_planned: !c.is_planned }])])} />Planned, never suggest cutting</label></span>
        <span className="with-mic"><input id={c.id} className="num" inputMode="decimal" placeholder="No limit" value={v[c.id] ?? ""} aria-invalid={parsed.find(([id]) => id === c.id)?.[1] === null} onChange={(e) => setV({ ...v, [c.id]: e.target.value })} /><Mic label={`${c.name} limit`} kind="amount" onText={(x) => setV((o) => ({ ...o, [c.id]: x }))} /></span>
      </div>)}</div>
      <div className="row" style={{ alignItems: "end" }}><div className="grow"><Field label="New category" mic={{ max: 60, onText: setName }}><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /></Field></div><button type="button" className="btn plain" onClick={add}>Add category</button></div>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="row between"><strong>Total <span className="num">{fmt(total)}</span></strong><button className="btn">{plan ? "Save changes" : "Set budget"}</button></div>
    </form>
  );
}

function Compare({ month }: { month: string }) {
  const { data, today, commit } = useVeyra();
  const s = monthSummary(data, month), plan = data.month_plans.find((p) => p.month === month);
  const { verdict, why } = monthVerdict(data, month, today);
  const lines = s.lines.filter((l) => l.budget || l.spent !== 0);
  if (!plan && !lines.length) return <section className="sheet"><p>Nothing was recorded for this month.</p></section>;
  return (
    <section className="sheet stack">
      <h2>Original budget against actual</h2>
      {verdict === "within" && <p className="note"><strong className="good">You stayed within your original budget.</strong></p>}
      {verdict === "over" && <p className="note bad"><strong>{fmt(s.spent - s.originalLimit)} over your original budget.</strong></p>}
      {verdict === "unknown" && <div className="note warning tight"><strong>Not enough data to tell</strong><p>{why}</p>{plan && !plan.complete_at && <button className="btn plain" style={{ justifySelf: "start" }} onClick={() => commit([upsert("month_plans", [{ ...plan, complete_at: new Date().toISOString() }])])}>Every expense is in</button>}</div>}
      <div className="scroll"><table>
        <thead><tr><th>Category</th><th className="num">Original</th><th className="num">Updated</th><th className="num">Spent</th></tr></thead>
        <tbody>
          {lines.map((l) => <tr key={l.category.id}><td>{l.category.name}<br /><span className={`small ${l.budget && l.left < 0 ? "over" : "soft"}`}>{l.budget ? leftText(l.left) : "No limit"}</span></td><td className="num">{l.budget && fmt(l.budget.original_amount)}</td><td className="num">{l.budget && fmt(l.limit)}</td><td className="num">{fmt(l.spent)}</td></tr>)}
          {s.uncategorized !== 0 && <tr><td>Uncategorized</td><td /><td /><td className="num">{fmt(s.uncategorized)}</td></tr>}
          <tr><th>Total</th><th className="num">{fmt(s.originalLimit)}</th><th className="num">{fmt(s.limit)}</th><th className="num">{fmt(s.spent)}</th></tr>
        </tbody>
      </table></div>
    </section>
  );
}
