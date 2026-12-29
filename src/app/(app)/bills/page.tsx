"use client";
import { useState, type FormEvent } from "react";
import { CategoryOptions, Dialog, Field } from "@/components/ui";
import { blankTx, payBill, remove, upsert } from "@/lib/actions";
import { useVeyra } from "@/lib/store";
import type { Bill } from "@/lib/types";
import { usualAccount } from "@/lib/engine";
import { daysBetween, fmt, fmtDate, isValidDate, newRow, parseAmount, toInput } from "@/lib/util";

export default function Bills() {
  const { data, today } = useVeyra();
  const [edit, setEdit] = useState<Bill | "new" | null>(null), [pay, setPay] = useState<Bill | null>(null);
  const by = (s: Bill["status"]) => data.bills.filter((b) => b.status === s).sort((a, b) => (s === "paid" ? b.due.localeCompare(a.due) : a.due.localeCompare(b.due)));
  const up = by("upcoming"), paid = by("paid");
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <div className="row between"><h1>Bills</h1><button className="btn" onClick={() => setEdit("new")}>Add a bill</button></div>
      <section className="sheet stack"><h2>Upcoming</h2><p className="soft">These are not counted as spent. A bill moves to paid when its payment shows up.</p>
        {up.length ? <ul className="ledger">{up.map((b) => <li key={b.id} className="tight">
          <div className="row between"><span><strong>{b.name}</strong>{b.monthly && <span className="soft small"> every month</span>}<br /><span className={`small ${b.due < today ? "over" : "soft"}`}>{b.due < today ? "Was due" : "Due"} {fmtDate(b.due)}</span></span><strong className="num">{fmt(b.amount)}</strong></div>
          <div className="row"><button className="btn plain" onClick={() => setPay(b)}>Mark as paid</button><button className="link" onClick={() => setEdit(b)}>Edit</button></div>
        </li>)}</ul> : <p>No upcoming bills.</p>}</section>
      {paid.length > 0 && <section className="sheet stack"><h2>Paid</h2><ul className="ledger">{paid.slice(0, 24).map((b) => <li key={b.id} className="row between"><span>{b.name}<br /><span className="small soft">Due {fmtDate(b.due)}</span></span><span className="num">{fmt(b.amount)}</span></li>)}</ul></section>}
      {edit && <BillForm bill={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      {pay && <PayForm bill={pay} onClose={() => setPay(null)} />}
    </div>
  );
}

function BillForm({ bill, onClose }: { bill: Bill | null; onClose: () => void }) {
  const { uid, today, commit, say } = useVeyra();
  const [name, setName] = useState(bill?.name ?? ""), [amount, setAmount] = useState(bill ? toInput(bill.amount) : ""), [due, setDue] = useState(bill?.due ?? today);
  const [cat, setCat] = useState(bill?.category_id ?? ""), [monthly, setMonthly] = useState(bill?.monthly ?? true), [error, setError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = parseAmount(amount);
    if (!name.trim() || !a || !isValidDate(due)) return setError("Enter a name, an amount above zero and a due date.");
    commit([upsert("bills", [{ ...(bill ?? { ...newRow(uid), status: "upcoming" as const, transaction_id: null, source: "manual" as const, source_key: null }), name: name.trim(), amount: a, due, category_id: cat || null, monthly }])]);
    say("Bill saved."); onClose();
  };
  return (
    <Dialog title={bill ? "Edit bill" : "Add a bill"} onClose={onClose}><form className="stack" onSubmit={submit}>
      <Field label="Name" hint="Use the name that appears on the payment, so Veyra can match it." mic={{ max: 80, onText: setName }}><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="two"><Field label="Amount (₹)" mic={{ kind: "amount", onText: setAmount }}><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field><Field label="Due" mic={{ kind: "due", onText: setDue }}><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field></div>
      <Field label="Category" hint="For a credit card bill, leave this empty. Its purchases already count."><select value={cat} onChange={(e) => setCat(e.target.value)}><CategoryOptions none="None" /></select></Field>
      <label className="check"><input type="checkbox" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} /><span>Repeats every month</span></label>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="row between"><button className="btn">Save bill</button>{bill && <button type="button" className="link over" onClick={() => { commit([remove("bills", [bill.id])]); say("Bill deleted.", () => commit([upsert("bills", [bill])])); onClose(); }}>Delete bill</button>}</div>
    </form></Dialog>
  );
}

function PayForm({ bill, onClose }: { bill: Bill; onClose: () => void }) {
  const { data, uid, today, commit, say } = useVeyra();
  const taken = new Set(data.bills.map((b) => b.transaction_id));
  const options = data.transactions.filter((t) => t.direction === "out" && t.status === "settled" && !t.held && ["expense", "emi", "card_bill"].includes(t.kind) && !taken.has(t.id) && Math.abs(daysBetween(t.date, bill.due)) <= 31)
    .sort((a, b) => Math.abs(a.amount - bill.amount) - Math.abs(b.amount - bill.amount)).slice(0, 20);
  const [id, setId] = useState(options[0]?.amount === bill.amount ? options[0].id : "");
  const [account, setAccount] = useState(usualAccount(data));
  return (
    <Dialog title={`Mark ${bill.name} as paid`} onClose={onClose}><form className="stack" onSubmit={(e) => {
      e.preventDefault();
      const t = data.transactions.find((x) => x.id === id) ?? blankTx(uid, {
        account_id: account, date: today, amount: bill.amount, merchant: bill.name, category_id: bill.category_id,
        kind: !bill.category_id && /card/i.test(bill.name) ? "card_bill" : data.categories.find((c) => c.id === bill.category_id)?.key === "emi" ? "emi" : "expense",
      });
      commit(payBill(data, bill, t)); say("Marked as paid."); onClose();
    }}>
      <Field label="Payment"><select value={id} onChange={(e) => setId(e.target.value)}><option value="">Not in Veyra yet, add {fmt(bill.amount)} today</option>{options.map((t) => <option key={t.id} value={t.id}>{t.merchant}, {fmt(t.amount)}, {t.date}</option>)}</select></Field>
      {!id && <Field label="Paid from"><select value={account} onChange={(e) => setAccount(e.target.value)}>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>}
      <button className="btn">Mark as paid</button>
    </form></Dialog>
  );
}
