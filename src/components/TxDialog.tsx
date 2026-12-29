"use client";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Mic, canListen, useSpeech } from "./Mic";
import { SayGuide, SpokenList } from "./SpokenList";
import { Dialog, Field, Icon, KIND_LABEL, CategoryOptions, TxRow } from "./ui";
import { pairOps, unpair } from "@/lib/accounts";
import { blankTx, deleteTxs, directionOf, saveTx, setCategory, upsert } from "@/lib/actions";
import { findCategory } from "@/lib/classify";
import { usualAccount } from "@/lib/engine";
import { plan, refundCandidates } from "@/lib/reconcile";
import { parseEntries, type Spoken } from "@/lib/voice";
import { useVeyra } from "@/lib/store";
import type { Kind, Op, Status, Tx } from "@/lib/types";
import { fmt, isValidDate, parseAmount, parseAmountOrZero, percentOf, toInput } from "@/lib/util";

/** Add or edit one record. Pass a transaction to edit it. */
export function TxDialog({ tx, preset, speak, onClose }: { tx?: Tx; preset?: Partial<Tx>; speak?: boolean; onClose: () => void }) {
  const { data, uid, today, commit, say } = useVeyra();
  const init = tx ?? preset;
  const [amount, setAmount] = useState(init?.amount ? toInput(init.amount) : "");
  const [merchant, setMerchant] = useState(init?.merchant ?? "");
  const [date, setDate] = useState(init?.date ?? today);
  const [account, setAccount] = useState(init?.account_id ?? usualAccount(data));
  const [kind, setKind] = useState<Kind>(init?.kind ?? "expense");
  const [category, setCat] = useState<string | null>(init?.category_id ?? null);
  const [touched, setTouched] = useState(!!init?.category_id);
  const [share, setShare] = useState(tx && tx.kind !== "refund" && tx.my_share !== null ? toInput(tx.my_share) : "");
  const [shareIn, setShareIn] = useState<"rupees" | "percent">("rupees");
  const [status, setStatus] = useState<Status>(tx?.status ?? "settled");
  const [currency, setCurrency] = useState(tx?.currency ?? "INR");
  const [note, setNote] = useState(tx?.note ?? "");
  const [refundOf, setRefundOf] = useState(tx?.refund_of ?? "");
  const pair = tx?.kind === "transfer" ? data.transactions.find((t) => t.id === tx.pair_id) : undefined;
  const [moveTo, setMoveTo] = useState(pair?.account_id ?? "");
  const [remember, setRemember] = useState(true);
  const [more, setMore] = useState(!!tx && tx.kind !== "refund" && tx.my_share !== null);
  const [error, setError] = useState("");
  const [twin, setTwin] = useState<Tx | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [heard, setHeard] = useState(""), [batch, setBatch] = useState<Spoken[] | null>(null), [turn, setTurn] = useState(0);
  // One record fills the form, several become a list. Nothing is saved until the user presses Save.
  const speech = useSpeech((said) => {
    const all = parseEntries(data, said, today), s = all[0];
    setHeard(said); setError(""); setTurn((n) => n + 1); setBatch(all.length > 1 ? all : null);
    if (all.length > 1) return `${all.length} records heard. Check them below, then save.`;
    if (s.amount) setAmount(toInput(s.amount));
    setKind(s.kind); setCurrency(s.currency); setMerchant(s.merchant); setNote(s.note);
    setCat(s.category_id); setTouched(!!s.category_id);
    setDate(s.date ?? today);
    if (s.account_id) setAccount(s.account_id);
    setMoveTo(s.to_account_id ?? "");
    setShare(s.share?.value ?? ""); setShareIn(s.share?.unit ?? "rupees");
    if (s.share || s.note || s.currency !== "INR") setMore(true);
    return !s.amount ? "No amount was heard. Say it again with the amount, or type it below." : s.several ? "More than one amount was heard, and the first is filled in. Add the others one at a time." : "Check the details below, then save.";
  }, { long: true });
  useEffect(() => { if (speak) speech.start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const spend = kind === "expense" || kind === "emi";
  const guessed = useMemo(() => (kind === "emi" ? data.categories.find((c) => c.key === "emi")?.id ?? null : findCategory(data, merchant)), [data, merchant, kind]);
  const cat = touched ? category : guessed;

  const shareOf = (total: number) => (shareIn === "percent" ? percentOf(share, total) : parseAmountOrZero(share));
  const total = parseAmount(amount), sharePreview = shareIn === "percent" && share.trim() && total ? percentOf(share, total) : null;

  const refundBase = blankTx(uid, { ...(tx ?? {}), account_id: account, date: isValidDate(date) ? date : today, amount: parseAmount(amount) ?? 1, kind: "refund", merchant });
  const purchases = kind === "refund" ? refundCandidates(data, refundBase).slice(0, 30) : [];

  function submit(e: FormEvent, sure = false) {
    e.preventDefault();
    const value = parseAmount(amount);
    if (!value) return setError("Enter an amount above zero, with up to two decimals.");
    if (!isValidDate(date) || date > today || date < "2000-01-01") return setError("Choose a date that is not in the future.");
    if (!/^[A-Z]{3}$/.test(currency)) return setError("Use a three-letter currency code, such as USD.");
    const mine = spend && share.trim() ? shareOf(value) : null;
    if (spend && share.trim() && (mine === null || mine > value)) return setError(shareIn === "percent" ? "Enter your share as a percentage from 0 to 100." : "Enter your share as an amount no larger than what was paid.");
    const name = merchant.trim() || (kind === "withdrawal" ? "Cash withdrawal" : KIND_LABEL[kind]);
    const purchase = kind === "refund" ? data.transactions.find((t) => t.id === refundOf) ?? null : null;
    const next: Tx = {
      ...(tx ?? blankTx(uid, { account_id: account, date, amount: value, kind, merchant: name })),
      account_id: account, date, amount: value, kind, merchant: name, note: note.trim(), currency, my_share: mine, status,
      direction: tx && (kind === "transfer" || (kind === "card_bill" && tx.kind === kind)) ? tx.direction : directionOf(kind), category_id: spend ? cat : purchase?.category_id ?? (kind === "refund" ? cat : null),
      refund_of: purchase?.id ?? null, held: false, review: spend && !cat && tx?.review === "category" ? "category" : null,
    };
    if (kind === "transfer" && moveTo === account) return setError("Choose two different accounts.");
    if (!tx && !sure) {
      const p = plan(data, [next])[0];
      if (p.verdict !== "new" && p.existing) { setTwin(p.existing); return; }
    }
    if (kind === "transfer" && pair) {
      // Both sides of a transfer always change together.
      commit([...saveTx(data, next), upsert("transactions", [{ ...pair, account_id: moveTo || pair.account_id, amount: value, date, status, currency }])]);
      say("Changes saved.");
    } else if (pair) {
      commit([...unpair(data, pair), ...saveTx(data, { ...next, pair_id: null })]); say("Changes saved.");
    } else if (kind === "transfer" && moveTo) {
      commit(pairOps(data, next, data.accounts.find((a) => a.id === moveTo)!)); say("Transfer saved. Both balances are updated.");
    } else if (tx && tx.category_id !== next.category_id && spend) {
      // Save the other edits first, then move the category so it can be remembered and undone.
      const base = { ...next, category_id: tx.category_id };
      const ops: Op[] = [...saveTx(data, base), ...setCategory(data, uid, base, next.category_id, remember)];
      commit(ops);
      say("Category changed. Both budgets are updated.", () => commit([upsert("transactions", [tx])]));
    } else {
      commit(saveTx(data, next));
      say(tx ? "Changes saved." : "Saved.");
    }
    onClose();
  }

  if (twin) return (
    <Dialog title="Is this already recorded?" onClose={onClose}>
      <p>This looks like a payment Veyra already has.</p>
      <TxRow tx={twin} />
      <div className="row"><button className="btn" onClick={onClose}>Yes, do not add it</button><button className="btn plain" onClick={(e) => submit(e, true)}>No, add it as well</button></div>
    </Dialog>
  );
  if (deleting && tx) return (
    <Dialog title="Delete this record?" onClose={onClose}>
      <TxRow tx={tx} /><p>This cannot be undone. Your totals will change straight away.</p>
      <div className="row"><button className="btn danger" onClick={() => { commit([...(pair ? unpair(data, pair) : []), ...deleteTxs(data, [tx.id])]); say("Record deleted."); onClose(); }}>Delete record</button><button className="btn plain" onClick={() => setDeleting(false)}>Keep it</button></div>
    </Dialog>
  );
  const sayIt = !tx && (canListen() ? <div className="say tight">
    <button type="button" className="btn plain" aria-pressed={speech.on} onClick={speech.toggle}><Icon name="mic" />{speech.on ? "Listening. Tap to finish" : heard ? "Say it again" : "Say it instead"}</button>
    {speech.on ? <p role="status">{speech.msg}</p> : speech.msg && <div role="status" className="tight">{heard && <p>Heard: “{heard}”</p>}<p className={heard ? "" : "small"}><strong>{speech.msg}</strong></p></div>}
    {heard && !speech.on ? <details><summary>What can I say?</summary><SayGuide full /></details> : <SayGuide full={!!speak || speech.on} />}
  </div> : speak && <p className="note">This browser cannot turn speech into text. Use Chrome, Edge or Safari, or type below.</p>);
  if (batch) return (
    <Dialog title="Add" onClose={onClose}>
      {sayIt}
      {!speech.on && <SpokenList key={turn} heard={batch} onDone={onClose} />}
    </Dialog>
  );
  return (
    <Dialog title={tx ? "Edit record" : "Add"} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        {sayIt}
        <Field label={`Amount (${currency === "INR" ? "₹" : currency})`} mic={{ kind: "amount", onText: setAmount }}><input className="num" inputMode="decimal" autoFocus={!tx && !speak} value={amount} onChange={(e) => setAmount(e.target.value)} style={{ fontSize: "1.5rem" }} /></Field>
        <Field label="Type"><select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label={kind === "expense" ? "Paid to" : "Description"} mic={{ max: 80, onText: setMerchant }}><input value={merchant} maxLength={80} onChange={(e) => setMerchant(e.target.value)} placeholder={kind === "expense" ? "Shop or person" : ""} /></Field>
        {spend && <Field label="Category"><select value={cat ?? ""} onChange={(e) => { setTouched(true); setCat(e.target.value || null); }}><CategoryOptions /></select></Field>}
        {tx && spend && cat && cat !== tx.category_id && <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Use this category for {merchant || "this merchant"} from now on</span></label>}
        {kind === "refund" && <Field label="Refund for" hint="Spending falls in the month the money came back."><select value={refundOf} onChange={(e) => setRefundOf(e.target.value)}><option value="">Not linked to a purchase</option>{purchases.map((p) => <option key={p.id} value={p.id}>{p.merchant}, {fmt(p.amount)}, {p.date}</option>)}</select></Field>}
        <div className="two">
          <Field label="Date" mic={{ kind: "date", onText: setDate }}><input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={kind === "withdrawal" ? "Taken from" : kind === "transfer" ? (tx?.direction === "in" ? "Moved to" : "Moved from") : spend ? "Paid from" : "Account"}><select value={account} onChange={(e) => setAccount(e.target.value)}>{data.accounts.filter((a) => kind !== "withdrawal" || a.kind !== "cash").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        </div>
        {kind === "transfer" && <Field label={tx?.direction === "in" ? "Moved from" : "Moved to"} hint="Both balances change. Nothing counts as spending."><select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>{!pair && <option value="">Not sure</option>}{data.accounts.filter((a) => a.id !== account).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>}
        {!more && <button type="button" className="link" style={{ justifySelf: "start" }} onClick={() => setMore(true)}>Split cost, status, currency or note</button>}
        {more && <>
          {spend && <fieldset className="field"><legend style={{ fontWeight: 600, fontSize: ".95rem" }}>My share</legend>
            <div style={{ display: "grid", gridTemplateColumns: canListen() ? "minmax(0, 1fr) 44px 84px" : "minmax(0, 1fr) 84px", gap: 8 }} className="mic-row">
              <input aria-label={shareIn === "percent" ? "My share in percent" : "My share in rupees"} inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} placeholder={shareIn === "percent" ? "Such as 50" : "Empty if all yours"} />
              <Mic label="My share" kind={shareIn === "percent" ? "percent" : "amount"} onText={setShare} />
              <select aria-label="Enter my share in" value={shareIn} onChange={(e) => { setShareIn(e.target.value as "rupees" | "percent"); setShare(""); }}><option value="rupees">₹</option><option value="percent">%</option></select>
            </div>
            <small className="soft" aria-live="polite">{sharePreview !== null ? `Your share is ${fmt(sharePreview, currency)}. Only this counts as spending.` : "If others pay you back, only your share counts as spending."}</small>
          </fieldset>}
          <div className="two">
            <Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value as Status)}><option value="settled">Paid</option><option value="pending">Pending</option><option value="failed">Failed</option></select></Field>
            <Field label="Currency" mic={{ kind: "currency", onText: setCurrency }}><input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></Field>
          </div>
          <Field label="Note" mic={{ max: 300, onText: setNote }}><input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
        </>}
        {currency !== "INR" && <p className="note warning">Amounts in {currency || "another currency"} stay out of your totals. When your bank shows the rupee amount, edit this record to use it.</p>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row between"><button className="btn">Save</button>{tx && <button type="button" className="link over" onClick={() => setDeleting(true)}>Delete</button>}</div>
      </form>
    </Dialog>
  );
}
