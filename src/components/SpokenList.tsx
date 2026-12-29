"use client";
import { useMemo, useState } from "react";
import { CategoryOptions, Field, KIND_LABEL } from "./ui";
import { pairOps } from "@/lib/accounts";
import { blankTx, directionOf, saveTx, upsert } from "@/lib/actions";
import { usualAccount } from "@/lib/engine";
import { plan } from "@/lib/reconcile";
import { useVeyra } from "@/lib/store";
import type { Kind, Op, Tx } from "@/lib/types";
import { applyOps, fmt, fmtDay, isValidDate, parseAmount, parseAmountOrZero, percentOf, toInput } from "@/lib/util";
import type { Spoken } from "@/lib/voice";

interface Line { id: string; on: boolean | null; amount: string; merchant: string; note: string; kind: Kind; category: string; date: string; account: string; to: string; share: Spoken["share"]; currency: string }

/** Everything heard in one go, to check and save together. */
export function SpokenList({ heard, onDone }: { heard: Spoken[]; onDone: () => void }) {
  const { data, uid, today, commit, say } = useVeyra();
  const usual = usualAccount(data);
  const [lines, setLines] = useState<Line[]>(() => heard.map((h) => ({
    id: crypto.randomUUID(), on: null, amount: h.amount ? toInput(h.amount) : "", merchant: h.merchant, note: h.note, kind: h.kind, category: h.category_id ?? "",
    date: h.date ?? today, account: h.account_id ?? usual, to: h.to_account_id ?? "", share: h.share, currency: h.currency,
  })));
  const [error, setError] = useState("");
  const set = (id: string, x: Partial<Line>) => { setError(""); setLines((l) => l.map((y) => (y.id === id ? { ...y, ...x } : y))); };

  const rows = useMemo(() => {
    const made = lines.map((l): Tx | null => {
      const amount = parseAmount(l.amount), spend = l.kind === "expense" || l.kind === "emi";
      if (!amount || !isValidDate(l.date) || l.date > today || l.date < "2000-01-01" || (l.kind === "transfer" && l.to === l.account)) return null;
      const mine = spend && l.share ? (l.share.unit === "percent" ? percentOf(l.share.value, amount) : parseAmountOrZero(l.share.value)) : null;
      return blankTx(uid, { id: l.id, account_id: l.account, date: l.date, amount, kind: l.kind, direction: directionOf(l.kind), currency: l.currency, note: l.note,
        merchant: l.merchant.trim() || (l.kind === "withdrawal" ? "Cash withdrawal" : KIND_LABEL[l.kind]), category_id: spend ? l.category || null : null,
        my_share: mine !== null && mine <= amount ? mine : null });
    });
    const seen = new Map(plan(data, made.filter((t): t is Tx => !!t)).map((p) => [p.tx.id, p]));
    return lines.map((line, i) => {
      const tx = made[i], p = seen.get(line.id), twin = p && p.verdict !== "new" ? p.existing : null;
      return { line, tx, twin, on: line.on ?? !twin }; // something already recorded starts unticked
    });
  }, [lines, data, uid, today]);
  const picked = rows.filter((r) => r.on);

  function save() {
    if (picked.some((r) => !r.tx)) return setError("Check the ticked records. Each needs an amount above zero, a date that is not in the future, and two different accounts for a transfer.");
    const ops: Op[] = [];
    let now = data;
    for (const { tx, line } of picked) {
      const to = tx!.kind === "transfer" && data.accounts.find((a) => a.id === line.to);
      const next = to ? pairOps(now, tx!, to) : saveTx(now, tx!);
      now = applyOps(now, next); ops.push(...next);
    }
    commit(ops); say(picked.length === 1 ? "Saved." : `${picked.length} records saved.`); onDone();
  }
  return <>
    <ul className="ledger">{rows.map(({ line: l, tx, twin, on }, i) => {
      const n = `record ${i + 1}`, spend = l.kind === "expense" || l.kind === "emi", account = data.accounts.find((a) => a.id === l.account)?.name;
      return <li key={l.id} className="tight">
        <div className="spoken-line">
          <input type="checkbox" aria-label={`Include ${n}`} checked={on} onChange={() => set(l.id, { on: !on })} />
          <input aria-label={`Name of ${n}`} value={l.merchant} maxLength={80} placeholder={KIND_LABEL[l.kind]} onChange={(e) => set(l.id, { merchant: e.target.value })} />
          <input aria-label={`Amount of ${n}`} className="num" inputMode="decimal" value={l.amount} aria-invalid={on && !parseAmount(l.amount)} placeholder="Amount" onChange={(e) => set(l.id, { amount: e.target.value })} />
        </div>
        {spend && <select aria-label={`Category of ${n}`} value={l.category} onChange={(e) => set(l.id, { category: e.target.value })}><CategoryOptions /></select>}
        {twin && <p className="small"><span className="tag w">Already recorded?</span> {twin.merchant}, {fmt(twin.amount)}, {fmtDay(twin.date)}. Tick it to add it as well.</p>}
        <details><summary className="small">{l.kind === "expense" ? "" : `${KIND_LABEL[l.kind]}, `}{l.date === today ? "today" : isValidDate(l.date) ? fmtDay(l.date) : "no date"}, {account}{tx?.my_share != null ? `, my share ${fmt(tx.my_share)}` : ""}{l.currency !== "INR" ? `, in ${l.currency}` : ""}</summary>
          <div className="stack" style={{ paddingTop: 10 }}>
            <Field label="Type"><select value={l.kind} onChange={(e) => set(l.id, { kind: e.target.value as Kind })}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Date"><input type="date" value={l.date} max={today} onChange={(e) => set(l.id, { date: e.target.value })} /></Field>
            <Field label="Account"><select value={l.account} onChange={(e) => set(l.id, { account: e.target.value })}>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
            {l.kind === "transfer" && <Field label="Moved to"><select value={l.to} onChange={(e) => set(l.id, { to: e.target.value })}><option value="">Not sure</option>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>}
          </div></details>
      </li>;
    })}</ul>
    {error && <p className="err" role="alert">{error}</p>}
    <div><button type="button" className="btn" disabled={!picked.length} onClick={save}>Save {picked.length} {picked.length === 1 ? "record" : "records"}</button></div>
  </>;
}

/** What to say, in the user's own account names. */
export function SayGuide({ full }: { full: boolean }) {
  const { data } = useVeyra();
  const bank = data.accounts.find((a) => a.kind === "bank" && a.name !== "Bank account")?.name.replace(/ bank$/i, "");
  return (
    <div className="tight guide">
      <p><strong>Say:</strong> spent <mark>amount</mark> on <mark>shop or item</mark> <mark>day</mark> {bank ? "from" : "in"} <mark>{bank ? "account" : "cash"}</mark></p>
      <dl>
        <dt>One record</dt><dd>“Spent 250 rupees on Swiggy yesterday{bank ? ` from ${bank}` : ""}”</dd>
        <dt>Several</dt><dd>“250 on Swiggy, 340 on Uber and 60 for milk in cash”</dd>
      </dl>
      <details open={full}><summary>More examples</summary><dl style={{ paddingTop: 6 }}>
        <dt>Same day for all</dt><dd>“Yesterday, 250 on Swiggy and 340 on Uber”</dd>
        <dt>Shared cost</dt><dd>“1,200 for dinner, my share is 400”</dd>
        <dt>Money in</dt><dd>“Received 500 from Ravi today”</dd>
        <dt>Cash taken out</dt><dd>“Withdrew 2,000 from ATM”</dd>
      </dl><p className="small soft" style={{ paddingTop: 6 }}>Only the amount is a must. A day applies to the record you say it with, or to all of them if you say it first. Without a day, Veyra uses today.</p></details>
    </div>
  );
}
