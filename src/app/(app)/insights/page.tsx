"use client";
import Link from "next/link";
import { useState } from "react";
import { LineGraph } from "@/components/LineGraph";
import { PeriodPicker, UnitSwitch, rangeText } from "@/components/PeriodPicker";
import { useOpenTx } from "@/components/Shell";
import { TxRow } from "@/components/ui";
import { acceptReallocation, upsert } from "@/lib/actions";
import { compareWeeks, reallocation, weeklySuggestion } from "@/lib/insights";
import { rangeOf, type Period, type Unit } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import type { Suggestion } from "@/lib/types";
import { fmt, fmtDay, monthOf } from "@/lib/util";

export default function Insights() {
  const { data, uid, today, commit, say } = useVeyra();
  const open = useOpenTx();
  const w = compareWeeks(data, today), weekly = weeklySuggestion(data, uid, today), move = reallocation(data, uid, today);
  const [view, setView] = useState<"line" | "list">("line"), [unit, setUnit] = useState<Unit>("month"), [period, setPeriod] = useState<Period>({ month: monthOf(today), day: null });
  const range = rangeOf(data, period, unit, today);
  const diff = w.now - w.before;
  const evidence = (s: Suggestion) => <details open><summary>Based on these purchases</summary>{s.tx_ids.flatMap((id) => data.transactions.find((t) => t.id === id) ?? []).map((t) => <TxRow key={t.id} tx={t} onOpen={(x) => open({ tx: x })} />)}</details>;
  const mark = (s: Suggestion, status: Suggestion["status"]) => commit([upsert("suggestions", [{ ...s, status }])]);
  return (
    <div className="stack">
    <section className="sheet stack">
      <div className="row between"><h1>{view === "line" ? "How it adds up" : "This week and last"}</h1><div className="segs" role="group" aria-label="View"><button className="seg" aria-pressed={view === "line"} onClick={() => setView("line")}>Line graph</button><button className="seg" aria-pressed={view === "list"} onClick={() => setView("list")}>Biggest changes</button></div></div>
      {view === "line" ? <>
        <div className="row between"><UnitSwitch unit={unit} onChange={setUnit} /><PeriodPicker value={period} onChange={(p) => { setPeriod(p); if (p.day) setUnit("week"); }} /></div>
        <p className="soft">{rangeText(range.from, range.to, unit)}, added up day by day</p>
        <LineGraph period={period} unit={unit} />
      </> : <>
        <p className="soft">{fmtDay(w.start)} to {fmtDay(w.end)}, against the same days last week</p>
        {!w.enough ? <p>Not enough to compare yet. Veyra needs spending in both weeks.</p> : <>
          <div className="sides"><div><span className="soft">This week</span><strong className="num" style={{ fontSize: "1.5rem" }}>{fmt(w.now)}</strong></div><div><span className="soft">Last week</span><strong className="num" style={{ fontSize: "1.5rem" }}>{fmt(w.before)}</strong></div></div>
          <p><strong>{diff === 0 ? "You have spent the same in both weeks." : `You have spent ${fmt(Math.abs(diff))} ${diff > 0 ? "more" : "less"} this week.`}</strong></p>
          <ul className="ledger">{w.changes.slice(0, 5).map((c, i) => <li key={c.category?.id ?? "none"} className="tight">
            <div className="row between"><h3>{c.category?.name ?? "Uncategorized"}</h3><strong className="num">{fmt(Math.abs(c.diff))} {c.diff > 0 ? "more" : "less"}</strong></div>
            {i === 0 && <div><p className="small soft">The largest change. {c.diff > 0 ? "Bought this week" : "Bought last week"}:</p>{c.purchases.map((t) => <TxRow key={t.id} tx={t} onOpen={(x) => open({ tx: x })} />)}</div>}
          </li>)}</ul></>}
      </>}
    </section>
      <div className="cols even">
        <section className="sheet stack">
          <h2>This week's suggestion</h2>
          {!weekly.suggestion ? <p>No suggestion this week. {weekly.missing}</p>
            : weekly.suggestion.status === "dismissed" ? <p>You dismissed this week's suggestion. The next one comes on Monday.</p>
            : <><h3>{weekly.suggestion.title}</h3><p>{weekly.suggestion.body}</p>{evidence(weekly.suggestion)}
              {weekly.suggestion.status === "accepted" ? <p className="good">You are trying this one.</p> : <div className="row"><button className="btn" onClick={() => mark(weekly.suggestion!, "accepted")}>I will try this</button><button className="btn plain" onClick={() => mark(weekly.suggestion!, "dismissed")}>Dismiss</button></div>}</>}
        </section>
        <section className="sheet stack">
          <h2>Move budget between categories</h2>
          {move ? <><h3>{move.title}</h3><p>{move.body}</p>{evidence(move)}
            <div className="row"><button className="btn" onClick={() => { commit(acceptReallocation(data, move, monthOf(today), new Date())); say("Limits updated. Your total is the same."); }}>Approve the move</button><button className="btn plain" onClick={() => mark(move, "dismissed")}>Leave my budget as it is</button></div></>
            : <p>Nothing to move right now. A suggestion appears when one category is running over and another has room. For ways to cut down, see <Link href="/budget">Budget</Link>.</p>}
        </section>
      </div>
    </div>
  );
}
