"use client";
import { useState } from "react";
import { useOpenTx } from "@/components/Shell";
import { CategoryOptions, TxRow } from "@/components/ui";
import { answerTransfer, confirmRefund, deleteTxs, resolveMatch, setCategory, upsert } from "@/lib/actions";
import { reviewItems } from "@/lib/engine";
import { refundCandidates } from "@/lib/reconcile";
import { useVeyra } from "@/lib/store";
import type { Match, Source, Tx } from "@/lib/types";
import { fmt, fmtDate, fmtDay } from "@/lib/util";

const FROM: Record<Source, string> = { manual: "You typed this in", statement: "Bank statement", email: "Email" };
export default function Review() {
  const { data } = useVeyra();
  const items = reviewItems(data);
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <h1>Needs review</h1>
      {!items.length && <p className="sheet">Nothing to review. Your totals include every record.</p>}
      {items.map((i) => i.type === "match" ? <MatchCard key={i.id} m={data.matches.find((m) => m.id === i.id)!} /> : <TxCard key={i.id} t={data.transactions.find((t) => t.id === i.id)!} />)}
    </div>
  );
}

function MatchCard({ m }: { m: Match }) {
  const { data, commit, say } = useVeyra();
  const t = data.transactions.find((x) => x.id === m.transaction_id);
  if (!t) return null;
  const pick = (p: "existing" | "incoming" | "both") => { commit(resolveMatch(data, m, p)); say(p === "both" ? "Both payments are counted." : "Counted once."); };
  const side = (x: Tx) => <div><span className="small soft">{FROM[x.source]}</span><strong className="num" style={{ fontSize: "1.25rem" }}>{fmt(x.amount, x.currency)}</strong><span>{x.merchant}</span><span className="small soft">{fmtDate(x.date)}</span></div>;
  return (
    <section className="sheet stack">
      <h2>{m.reason === "amount" ? "Which amount is right?" : "Is this the same payment?"}</h2>
      <div className="sides">{side(t)}{side(m.candidate)}</div>
      <div className="row">
        {m.reason === "amount" ? <><button className="btn" onClick={() => pick("existing")}>Use {fmt(t.amount)}</button><button className="btn" onClick={() => pick("incoming")}>Use {fmt(m.candidate.amount)}</button></>
          : <button className="btn" onClick={() => pick("existing")}>Same payment, count once</button>}
        <button className="btn plain" onClick={() => pick("both")}>Two separate payments</button>
      </div>
      <p className="small soft">Only the first one is counted until you choose.</p>
    </section>
  );
}

function TxCard({ t }: { t: Tx }) {
  const { data, uid, commit, say } = useVeyra();
  const open = useOpenTx();
  const [cat, setCat] = useState(t.category_id ?? "");
  const options = t.review === "refund" ? refundCandidates(data, t).slice(0, 30) : [];
  const [purchase, setPurchase] = useState(options[0]?.id ?? "");
  const pair = data.transactions.find((x) => x.id === t.pair_id);
  const save = (x: Partial<Tx>) => commit([upsert("transactions", [{ ...t, review: null, held: false, ...x }])]);
  const title = { category: "Which category is this?", refund: "Is this a refund?", transfer: "Did you move this between your own accounts?", email: "Did you make this payment?" }[t.review ?? ""] ?? "Check this record";
  return (
    <section className="sheet stack">
      <h2>{title}</h2>
      <div><TxRow tx={t} onOpen={(x) => open({ tx: x })} />{t.note && <p className="small soft clip" style={{ padding: "0 4px" }}>{t.note}</p>}</div>
      {t.review === "transfer" && pair && <><TxRow tx={pair} /><div className="row"><button className="btn" onClick={() => { commit(answerTransfer(data, t, true)); say("Marked as a transfer. It does not count as spending."); }}>Yes, it is a transfer</button><button className="btn plain" onClick={() => commit(answerTransfer(data, t, false))}>No, they are separate</button></div></>}
      {t.review === "transfer" && !pair && <button className="btn" onClick={() => save({})}>Keep as an expense</button>}
      {t.review === "refund" && <>
        <label className="field"><span>Refund for</span><select value={purchase} onChange={(e) => setPurchase(e.target.value)}><option value="">Not linked to a purchase</option>{options.map((p) => <option key={p.id} value={p.id}>{p.merchant}, {fmt(p.amount)}, {fmtDay(p.date)}</option>)}</select></label>
        <div className="row"><button className="btn" onClick={() => { commit(confirmRefund(data, t, options.find((p) => p.id === purchase) ?? null)); say("Refund applied. Spending is lower."); }}>Yes, apply the refund</button><button className="btn plain" onClick={() => save({ kind: "income", category_id: null, refund_of: null })}>No, it is other money received</button></div>
      </>}
      {(t.review === "category" || t.review === "email") && <>
        {(t.kind === "expense" || t.kind === "emi") && <label className="field"><span>Category</span><select value={cat} onChange={(e) => setCat(e.target.value)}><CategoryOptions /></select></label>}
        <div className="row">
          {t.review === "category" ? <><button className="btn" disabled={!cat} onClick={() => { commit(setCategory(data, uid, t, cat, true)); say(`${t.merchant} will use this category from now on.`, () => commit([upsert("transactions", [t])])); }}>Save category</button><button className="btn plain" onClick={() => save({})}>Leave uncategorized</button></>
            : <><button className="btn" onClick={() => { save({ category_id: cat || null }); say("Added to your records."); }}>Yes, count it</button><button className="btn plain" onClick={() => commit(deleteTxs(data, [t.id]))}>No, remove it</button></>}
          <button className="link" onClick={() => open({ tx: t })}>Edit details</button>
        </div>
      </>}
    </section>
  );
}
