"use client";
import Link from "next/link";
import { useState } from "react";
import { useOpenTx } from "@/components/Shell";
import { Mic } from "@/components/Mic";
import { PeriodPicker } from "@/components/PeriodPicker";
import { CategoryOptions, TxRow } from "@/components/ui";
import { coverage, reviewItems, spendOf } from "@/lib/engine";
import type { Period } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import { fmt, fmtDate, fmtDay, fmtMonth, monthOf } from "@/lib/util";

export default function Spending() {
  const { data, today } = useVeyra();
  const open = useOpenTx();
  const [period, setPeriod] = useState<Period>({ month: monthOf(today), day: null });
  const { month, day } = period;
  const [cat, setCat] = useState("all"), [acc, setAcc] = useState(""), [q, setQ] = useState("");
  const list = data.transactions.filter((t) => (day ? t.date === day : monthOf(t.date) === month) && (cat === "all" || (t.category_id ?? "") === cat && (cat !== "" || spendOf(t) !== 0))
    && (!acc || t.account_id === acc) && (!q || `${t.merchant} ${t.note}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (b.date + b.created_at).localeCompare(a.date + a.created_at));
  const days = [...new Set(list.map((t) => t.date))];
  const review = reviewItems(data).length;
  return (
    <div className="cols">
      <div className="stack">
        <div className="row between"><h1>{day ? fmtDate(day) : fmtMonth(month)}</h1><PeriodPicker value={period} onChange={setPeriod} /></div>
        <div className="two">
          <select aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}><option value="all">All categories</option><CategoryOptions /></select>
          <select aria-label="Account" value={acc} onChange={(e) => setAcc(e.target.value)}><option value="">All accounts</option>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        </div>
        <div className="with-mic"><input type="search" aria-label="Search records" placeholder="Search by name or note" value={q} onChange={(e) => setQ(e.target.value)} /><Mic label="Search records" onText={setQ} /></div>
        <p><strong className="num">{fmt(list.reduce((s, t) => s + spendOf(t), 0))}</strong> spent across {list.length} {list.length === 1 ? "record" : "records"}</p>
        {days.length ? <section className="sheet"><ul className="ledger">{days.map((d) => <li key={d}><h3 className="soft small">{fmtDay(d)}</h3>{list.filter((t) => t.date === d).map((t) => <TxRow key={t.id} tx={t} onOpen={(x) => open({ tx: x })} />)}</li>)}</ul></section>
          : <section className="sheet tight"><p>No records match.</p><div className="row"><button className="btn" onClick={() => open({})}>Add an expense</button><Link className="btn plain" href="/import">Upload a statement</Link></div></section>}
      </div>
      <div className="stack">
        {review > 0 && <p className="note warning"><Link href="/review">{review} {review === 1 ? "record needs" : "records need"} your review</Link></p>}
        <section className="sheet stack">
          <h2>What your records cover</h2>
          <ul className="ledger">{coverage(data, today).map((c) => <li key={c.account.id} className="tight">
            <div className="row between"><h3>{c.account.name}{c.account.last4 && ` ••${c.account.last4}`}</h3>{c.stale && !c.byHand && <span className="tag w">Out of date</span>}</div>
            <p className="small">{c.from ? `${fmtDate(c.from)} to ${fmtDate(c.to!)}` : "Nothing recorded yet"}{c.byHand && c.from ? ". Added one by one, so some payments may be missing." : ""}</p>
            {c.gaps.map((g) => <p key={g.from} className="small over">Missing {fmtDay(g.from)} to {fmtDay(g.to)}</p>)}
            {c.updated && <p className="small soft">Last updated {fmtDate(c.updated.slice(0, 10))}</p>}
          </li>)}</ul>
          <Link className="btn plain" href="/import">Upload a statement</Link>
        </section>
      </div>
    </div>
  );
}
