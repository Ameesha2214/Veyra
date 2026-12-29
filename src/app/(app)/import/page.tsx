"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { CategoryOptions, Field, KIND_LABEL } from "@/components/ui";
import { accountBalance, ownTransfer, pairAll } from "@/lib/accounts";
import { directionOf, importOps, statementTxs, upsert } from "@/lib/actions";
import { StatementError, parseHdfc, type Statement } from "@/lib/hdfc";
import { PasswordNeeded, readPdf } from "@/lib/pdf";
import { plan, type Verdict } from "@/lib/reconcile";
import { useVeyra } from "@/lib/store";
import type { Account, Kind, Tx } from "@/lib/types";
import { applyOps, fmt, fmtDate, fmtDay, newRow, stableId } from "@/lib/util";

const TAG: Record<Verdict, [string, string]> = {
  new: ["", ""], duplicate: ["Already saved", ""], merge: ["Matches your entry", ""], possible: ["May be a repeat", "w"], amount: ["Different amount", "w"],
};
export default function Import() {
  const { data, uid, commit } = useVeyra();
  const [file, setFile] = useState<{ name: string; bytes: ArrayBuffer } | null>(null);
  const [password, setPassword] = useState(""), [locked, setLocked] = useState<"" | "ask" | "wrong">("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [st, setSt] = useState<Statement | null>(null);
  const [accountId, setAccountId] = useState("");
  const [edits, setEdits] = useState<Record<string, Partial<Tx>>>({}), [skip, setSkip] = useState<Record<string, boolean>>({});
  const [holder, setHolder] = useState(""), [dest, setDest] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ added: number; matched: number; review: number } | null>(null);

  async function read(f: { name: string; bytes: ArrayBuffer }, pw?: string) {
    setBusy(true); setError("");
    try {
      const s = parseHdfc(await readPdf(f.bytes, pw));
      const banks = data.accounts.filter((a) => a.kind === "bank");
      const match = banks.find((a) => a.last4 && a.last4 === s.account_last4) ?? banks.find((a) => !a.last4);
      setAccountId(match?.id ?? "new"); setEdits({}); setSkip({}); setDest({}); setHolder(s.holder); setSt(s); setLocked(""); setFile(null);
    } catch (e) {
      if (e instanceof PasswordNeeded) setLocked(e.wrong ? "wrong" : "ask");
      else setError(e instanceof StatementError ? e.message : "This file could not be read. Try downloading it again.");
    } finally { setPassword(""); setBusy(false); }
  }
  async function choose(f?: File) {
    if (!f) return;
    setDone(null); setLocked("");
    if (f.size > 20_000_000) return setError("This file is over 20 MB. HDFC statements are much smaller, so check you picked the right one.");
    const next = { name: f.name, bytes: await f.arrayBuffer() };
    setFile(next); await read(next);
  }

  const account = useMemo<Account | null>(() => {
    if (!st) return null;
    return data.accounts.find((a) => a.id === accountId) ?? { ...newRow(uid, stableId(uid, "hdfc", st.account_last4 ?? "new")), name: "HDFC Bank", kind: "bank", last4: st.account_last4, balance: null, balance_on: null };
  }, [st, accountId, data.accounts, uid]);
  const rows = useMemo(() => {
    if (!st || !account) return [];
    const base = statementTxs(data, uid, st, account).map(({ row, tx }) => {
      const own = ownTransfer(data.accounts, account, uid, row.narration, holder);
      const found = own ? { ...tx, kind: "transfer" as const, category_id: null, held: false, review: null, merchant: own.to ? `Transfer ${row.dir === "out" ? "to" : "from"} ${own.to.name}` : tx.merchant } : tx;
      return { row, own: own?.to ?? null, tx: { ...found, ...edits[tx.id] } };
    });
    // Rows that failed the balance check start unticked.
    const on = (r: (typeof base)[number]) => !(skip[r.tx.id] ?? !!r.row.problem);
    const planned = plan(data, base.filter(on).map((r) => r.tx));
    let i = 0;
    return base.map((r) => ({ ...r, on: on(r), planned: on(r) ? planned[i++] : null }));
  }, [st, account, data, uid, edits, skip, holder]);
  const fresh = [...new Map(rows.flatMap((r) => (r.own && r.tx.kind === "transfer" && !data.accounts.some((a) => a.id === r.own!.id) ? [[r.own.id, r.own] as const] : []))).values()];
  const places = [...data.accounts, ...fresh].filter((a) => a.id !== account?.id && a.kind !== "card");
  const moveTo = (id: string, own: Account | null) => dest[id] ?? own?.id ?? "";
  const count = (v: Verdict[]) => rows.filter((r) => r.planned && v.includes(r.planned.verdict)).length;
  const wrongAccount = !!st?.account_last4 && !!account?.last4 && account.last4 !== st.account_last4;

  function save() {
    if (!st || !account) return;
    const planned = rows.flatMap((r) => (r.planned ? [r.planned] : []));
    const moves = rows.flatMap((r) => {
      const to = r.planned?.verdict === "new" && r.tx.kind === "transfer" && places.find((a) => a.id === moveTo(r.tx.id, r.own));
      return to ? [{ tx: r.tx, to }] : [];
    });
    const added = fresh.filter((a) => moves.some((m) => m.to.id === a.id));
    const base = applyOps(data, [upsert("accounts", [...(data.accounts.some((a) => a.id === account.id) ? [] : [account]), ...added])]);
    const ops = [upsert("accounts", added), ...importOps(base, uid, st, account, planned, `HDFC statement ${st.from} to ${st.to}`)];
    const after = applyOps(base, ops);
    commit([...ops, ...pairAll(after, moves)]);
    setDone({ added: count(["new"]), matched: count(["merge", "duplicate"]), review: count(["possible", "amount"]) + rows.filter((r) => r.planned?.verdict === "new" && r.tx.review).length });
    setSt(null);
  }
  const edit = (id: string, e: Partial<Tx>) => setEdits((x) => ({ ...x, [id]: { ...x[id], ...e } }));

  if (st) return (
    <div className="stack">
      <h1>Check before saving</h1>
      <p>{rows.length} transactions from {fmtDate(st.from)} to {fmtDate(st.to)}{st.account_last4 && `, account ending ${st.account_last4}`}. Nothing is saved until you confirm.</p>
      {st.warnings.map((w) => <p key={w} className="note warning">{w}</p>)}
      <div style={{ maxWidth: 360 }}><Field label="Save to account"><select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{data.accounts.filter((a) => a.kind === "bank").map((a) => <option key={a.id} value={a.id}>{a.name}{a.last4 && ` ••${a.last4}`}</option>)}<option value="new">New account</option></select></Field></div>
      <div style={{ maxWidth: 360 }}><Field label="Name on this account" hint="Used only here, to spot transfers to your own accounts. It is not saved." mic={{ max: 80, onText: setHolder }}><input value={holder} maxLength={80} onChange={(e) => setHolder(e.target.value)} /></Field></div>
      {fresh.length > 0 && <p className="note"><strong>{fresh.map((a) => a.name + (a.last4 ? ` ••${a.last4}` : "")).join(", ")}</strong> will be added to your accounts, because this statement shows transfers there. If one is not yours, change the type of those rows.</p>}
      {wrongAccount && <p className="err" role="alert">This statement ends in {st.account_last4}, but that account ends in {account!.last4}. Choose another account.</p>}
      <section className="sheet"><ul className="ledger">{rows.map(({ row, tx, on, planned, own }) => {
        const v = planned?.verdict ?? "new";
        return <li key={tx.id} className="tight" style={{ opacity: on && v !== "duplicate" ? 1 : .65 }}>
          <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
            <input type="checkbox" aria-label={`Include ${tx.merchant}, ${fmt(tx.amount)}`} checked={on} onChange={() => setSkip((s) => ({ ...s, [tx.id]: on }))} />
            <div className="grow"><strong>{tx.merchant}</strong> {on && TAG[v][0] && <span className={`tag ${TAG[v][1]}`}>{TAG[v][0]}{v === "amount" && `, you have ${fmt(planned!.existing!.amount)}`}</span>}<p className="small soft clip">{fmtDay(tx.date)}, {row.narration}</p>{row.problem && <p className="small over">{row.problem}</p>}</div>
            <strong className={`num ${row.dir === "in" ? "good" : ""}`}>{row.dir === "in" ? "+ " : ""}{fmt(tx.amount)}</strong>
          </div>
          {on && v !== "duplicate" && <div className="two">
            <select aria-label={`Type of ${tx.merchant}`} value={tx.kind} onChange={(e) => { const kind = e.target.value as Kind; const refund = kind === "refund"; edit(tx.id, { kind, held: refund, review: refund ? "refund" : null, ...(kind === "expense" || kind === "emi" ? {} : { category_id: null }) }); }}>
              {(Object.keys(KIND_LABEL) as Kind[]).filter((k) => k === "transfer" || directionOf(k) === row.dir).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
            {tx.kind === "transfer" && <select aria-label={`Other account for ${tx.merchant}`} value={moveTo(tx.id, own)} onChange={(e) => setDest((d) => ({ ...d, [tx.id]: e.target.value }))}><option value="">Account not known</option>{places.map((a) => <option key={a.id} value={a.id}>{a.name}{a.last4 && ` ••${a.last4}`}</option>)}</select>}
            {(tx.kind === "expense" || tx.kind === "emi") && <select aria-label={`Category of ${tx.merchant}`} value={tx.category_id ?? ""} onChange={(e) => edit(tx.id, { category_id: e.target.value || null, review: e.target.value ? null : "category" })}><CategoryOptions /></select>}
          </div>}
        </li>;
      })}</ul></section>
      {st.broken.length > 0 && <section className="sheet tight"><h2>Lines that could not be read</h2><p>Add these by hand if they are real payments.</p>{st.broken.map((b, i) => <p key={i} className="small soft clip">{b}</p>)}</section>}
      <div className="row"><button className="btn" disabled={wrongAccount} onClick={save}>Save {count(["new"])} new {count(["new"]) === 1 ? "record" : "records"}</button><button className="btn plain" onClick={() => setSt(null)}>Cancel</button></div>
    </div>
  );
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <h1>Upload a statement</h1>
      {done && <div className="note tight" role="status"><p><strong>{done.added} added.</strong> {done.matched > 0 && `${done.matched} were already in Veyra and are counted once.`}</p><p>{done.review > 0 && <><Link href="/review">{done.review} to review</Link>, or </>}<Link href="/">see what is left</Link></p></div>}
      {done && <section className="sheet tight"><h2>Balances now</h2><ul className="ledger">{data.accounts.map((a) => { const b = accountBalance(data, a); return <li key={a.id} className="row between"><span>{a.kind === "cash" ? "Cash in hand" : a.name}{a.last4 && ` ••${a.last4}`}</span>{b === null ? <Link href="/settings">Add balance</Link> : <strong className="num">{fmt(b)}</strong>}</li>; })}</ul></section>}
      <section className="sheet stack">
        <Field label="HDFC Bank account statement (PDF)" hint="Your browser reads the file here. The PDF itself is never uploaded."><input key={done ? "again" : "first"} type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} /></Field>
        {busy && <p role="status">Reading the statement…</p>}
        {locked && file && <form className="stack" onSubmit={(e) => { e.preventDefault(); void read(file, password); }}>
          <Field label="Password for this PDF" hint="Used once to open the file, then forgotten. This is not your NetBanking password. HDFC often uses your customer ID."><input type="password" autoComplete="off" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          {locked === "wrong" && <p className="err" role="alert">That password did not open the file. Try again.</p>}
          <button className="btn" disabled={!password || busy}>Open statement</button>
        </form>}
        {error && <p className="note bad" role="alert">{error}</p>}
      </section>
      <p className="soft">Other banks and credit card statements are not supported yet. Add those payments by hand and everything else still works.</p>
    </div>
  );
}
