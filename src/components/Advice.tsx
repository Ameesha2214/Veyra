"use client";
import Link from "next/link";
import { useOpenTx } from "./Shell";
import { TxRow } from "./ui";
import { budgetAdvice, reallocation } from "@/lib/insights";
import { useVeyra } from "@/lib/store";

/** Shown on Budget once a limit is close or crossed. Moving money between categories stays in Insights. */
export function Advice() {
  const { data, uid, today } = useVeyra();
  const open = useOpenTx();
  const list = budgetAdvice(data, today), move = reallocation(data, uid, today);
  if (!list.length) return null;
  return (
    <section className="sheet stack" id="advice">
      <h2>{list.some((a) => a.over) ? "How to get back on budget" : "How to stay within budget"}</h2>
      <ul className="ledger">{list.map((a) => <li key={a.key} className="tight">
        <h3 className={a.over ? "over" : ""}>{a.title}</h3>
        <ul className="dots">{a.steps.map((s) => <li key={s}>{s}</li>)}</ul>
        {a.purchases.length > 0 && <details><summary>See the payments</summary>{a.purchases.map((t) => <TxRow key={t.id} tx={t} onOpen={(x) => open({ tx: x })} />)}</details>}
      </li>)}</ul>
      {move && <p className="note">{move.title}? <Link href="/insights">Review this in Insights</Link></p>}
    </section>
  );
}
