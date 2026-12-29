"use client";
import Link from "next/link";
import { useState } from "react";
import { CashDialog } from "./CashDialog";
import { useOpenTx } from "./Shell";
import { Dialog, Field } from "./ui";
import { accountBalance, money, setBalance } from "@/lib/accounts";
import { upsert } from "@/lib/actions";
import { useVeyra } from "@/lib/store";
import type { Account } from "@/lib/types";
import { fmt, fmtDate, newRow, parseAmountOrZero, toInput } from "@/lib/util";

/** Every account with its balance, cash included. */
export function Accounts() {
  const { data } = useVeyra();
  const open = useOpenTx();
  const [edit, setEdit] = useState<Account | "new" | null>(null), [cash, setCash] = useState(false);
  const { rows, total, unknown } = money(data);
  return (
    <section className="sheet stack">
      <div className="row between"><h2>Accounts and cash</h2><button className="link" onClick={() => setEdit("new")}>Add account</button></div>
      <div><strong className="num" style={{ fontSize: "1.7rem", lineHeight: 1.1 }}>{fmt(total)}</strong><p className="small soft">{unknown ? `Total so far. ${unknown} ${unknown === 1 ? "account has" : "accounts have"} no balance yet.` : "Total in your accounts and cash"}</p></div>
      <ul className="ledger">{rows.map(({ account: a, balance }) => <li key={a.id} className="tight">
        <div className="row between"><span><strong>{a.kind === "cash" ? "Cash in hand" : a.name}</strong>{a.last4 && ` ••${a.last4}`}</span>
          {balance === null ? <button className="link" style={{ padding: 0 }} onClick={() => setEdit(a)}>Add balance</button> : <strong className={`num ${balance < 0 && a.kind !== "card" ? "over" : ""}`}>{fmt(balance)}{a.kind === "card" && <span className="soft small"> owed</span>}</strong>}</div>
        {a.kind === "cash" ? <>
          {balance! < 0 && <p className="note warning">You have entered more cash expenses than the cash recorded. Is a withdrawal missing?</p>}
          <div className="row"><button className="btn plain" onClick={() => open({ preset: { account_id: a.id } })}>Add cash expense</button><button className="btn plain" onClick={() => open({ preset: { kind: "withdrawal" } })}>Add withdrawal</button><button className="link" onClick={() => setCash(true)}>Correct the balance</button></div>
        </> : <div className="row between small"><span className="soft">{a.balance_on ? `Last confirmed ${fmtDate(a.balance_on)}, plus records since` : "Upload a statement or type the balance"}</span><button className="link" style={{ padding: 0 }} aria-label={`Edit ${a.name}`} onClick={() => setEdit(a)}>Edit</button></div>}
      </li>)}</ul>
      <p className="small"><Link href="/import">Upload a statement</Link> to update a bank balance.</p>
      {cash && <CashDialog onClose={() => setCash(false)} />}
      {edit && <AccountDialog account={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </section>
  );
}

function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const { data, uid, today, commit, say } = useVeyra();
  const now = account ? accountBalance(data, account) : null, shown = now === null ? "" : now < 0 ? `-${toInput(-now)}` : toInput(now);
  const [name, setName] = useState(account?.name ?? ""), [kind, setKind] = useState<Account["kind"]>(account?.kind ?? "bank"), [last4, setLast4] = useState(account?.last4 ?? "");
  const [balance, setBal] = useState(shown), [error, setError] = useState("");
  return <Dialog title={account ? "Edit account" : "Add account"} onClose={onClose}><form className="stack" onSubmit={(e) => {
    e.preventDefault();
    if (!name.trim()) return setError("Give the account a name.");
    if (last4 && !/^\d{4}$/.test(last4)) return setError("Enter only the last four digits.");
    const t = balance.trim(), size = t ? parseAmountOrZero(t.replace(/^-/, "")) : null;
    if (t && size === null) return setError("Enter the balance as a number, such as 12500.");
    let a: Account = { ...(account ?? { ...newRow(uid), balance: null, balance_on: null }), name: name.trim(), kind, last4: last4 || null };
    if (t !== shown || kind !== account?.kind) a = size === null ? { ...a, balance: null, balance_on: null } : setBalance(data, a, t.startsWith("-") ? -size : size, today);
    commit([upsert("accounts", [a])]); say("Account saved."); onClose();
  }}>
    <Field label="Name" hint="Use the bank's name, so transfers to it can be matched." mic={{ max: 80, onText: setName }}><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Kind"><select value={kind} onChange={(e) => setKind(e.target.value as Account["kind"])}><option value="bank">Bank account</option><option value="card">Credit card</option><option value="wallet">Wallet</option></select></Field>
    <Field label={kind === "card" ? "Amount owed now (₹)" : "Balance now (₹)"} hint="Veyra moves it with every record you add after this." mic={{ kind: "amount", onText: setBal }}><input inputMode="decimal" value={balance} onChange={(e) => setBal(e.target.value)} placeholder="Leave empty if you are not sure" /></Field>
    <Field label="Last four digits (optional)" hint="Helps match payments. Veyra never needs the full number." mic={{ kind: "digits", max: 4, onText: setLast4 }}><input inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value)} /></Field>
    {error && <p className="err" role="alert">{error}</p>}<button className="btn">Save account</button></form></Dialog>;
}
