"use client";
import Link from "next/link";
import { CatchUp } from "@/components/CatchUp";
import { useOpenTx } from "@/components/Shell";
import { Accounts } from "@/components/Accounts";
import { BudgetLine, Meter, TxRow } from "@/components/ui";
import { coverage, monthSummary, reviewItems } from "@/lib/engine";
import { useVeyra } from "@/lib/store";
import { daysInMonth, fmt, fmtDay, fmtMonth, monthEnd, monthOf } from "@/lib/util";

export default function Home() {
  const { data, today } = useVeyra();
  const open = useOpenTx();
  const month = monthOf(today), s = monthSummary(data, month);
  const days = daysInMonth(month) - +today.slice(8) + 1;
  const plan = data.month_plans.find((p) => p.month === month);
  const lines = s.lines.filter((l) => l.limit > 0 || l.spent !== 0).sort((a, b) => (b.limit ? b.spent / b.limit : 9) - (a.limit ? a.spent / a.limit : 9));
  const recent = data.transactions.filter((t) => monthOf(t.date) === month).sort((a, b) => (b.date + b.created_at).localeCompare(a.date + a.created_at));
  const review = reviewItems(data).length;
  const bills = data.bills.filter((b) => b.status === "upcoming").sort((a, b) => a.due.localeCompare(b.due));
  const stale = coverage(data, today).filter((c) => c.stale && !c.byHand);
  const gaps = coverage(data, today).filter((c) => c.gaps.length);
  return (
    <div className="cols">
      <div className="stack">
        <section className="sheet hero tight">
          <p className="soft">{fmtMonth(month)}</p>
          {s.limit > 0 ? <>
            <h1 className={`big num ${s.safe < 0 ? "over" : ""}`}>{fmt(Math.abs(s.safe))}</h1>
            <p>{s.safe < 0 ? (s.left < 0 ? "over your monthly budget" : "short once this month's bills are paid") : <>safe to spend, about <strong className="num">{fmt(Math.floor(s.safe / days / 100) * 100)}</strong> a day until {fmtDay(monthEnd(month))}</>}</p>
            <Meter spent={s.spent} limit={s.limit} held={s.billsDue} label="Whole month" />
            <p className="small soft num">{fmt(s.spent)} spent of {fmt(s.limit)}{s.billsDue > 0 && <>, {fmt(s.billsDue)} set aside for bills</>}</p>
          </> : <><h1>Set a budget to see what is safe to spend</h1><p>You have spent {fmt(s.spent)} so far this month.</p><p><Link className="btn" href="/budget">Set a budget</Link></p></>}
        </section>
        {plan?.copied && !plan.confirmed_at && <p className="note">Your limits were copied from last month. <Link href="/budget">Check them</Link></p>}
        {review > 0 && <p className="note warning"><Link href="/review">{review} {review === 1 ? "record needs" : "records need"} your review</Link></p>}
        {(stale.length > 0 || gaps.length > 0) && <p className="note">{stale.length > 0 ? `${stale.map((c) => c.account.name).join(", ")} is only up to date to ${fmtDay(stale[0].to!)}. ` : "Some dates are missing from your statements. "}<Link href="/import">Upload a statement</Link></p>}
        <CatchUp />
        <section className="sheet stack">
          <div className="row between"><h2>What is left</h2><Link href="/budget">Edit budget</Link></div>
          {lines.length ? <ul className="ledger">{lines.map((l) => <li key={l.category.id}>{l.limit > 0 ? <BudgetLine line={l} /> : <div className="row between"><h3>{l.category.name}</h3><span className="num">{fmt(l.spent)} <span className="soft">spent, no limit set</span></span></div>}</li>)}
            {s.uncategorized !== 0 && <li className="row between"><h3>Uncategorized</h3><span className="num">{fmt(s.uncategorized)}</span></li>}</ul> : <p className="soft">No category limits yet.</p>}
        </section>
      </div>
      <div className="stack">
        <Accounts />
        <section className="sheet tight">
          <div className="row between"><h2>Upcoming bills</h2><Link href="/bills">All bills</Link></div>
          {bills.length ? <ul className="ledger">{bills.slice(0, 4).map((b) => <li key={b.id} className="row between"><span>{b.name}<br /><span className={`small ${b.due < today ? "over" : "soft"}`}>{b.due < today ? "Was due" : "Due"} {fmtDay(b.due)}</span></span><strong className="num">{fmt(b.amount)}</strong></li>)}</ul> : <p className="soft">None recorded. Add bills to keep money aside for them.</p>}
        </section>
        <section className="sheet tight">
          <div className="row between"><h2>Latest records</h2><Link href="/spending">See all</Link></div>
          {recent.length ? <ul>{recent.slice(0, 5).map((t) => <li key={t.id}><TxRow tx={t} onOpen={(x) => open({ tx: x })} /></li>)}</ul>
            : <><p>No expenses yet.</p><div className="row"><button className="btn" onClick={() => open({})}>Add an expense</button><Link className="btn plain" href="/import">Upload a statement</Link></div></>}
        </section>
      </div>
    </div>
  );
}
