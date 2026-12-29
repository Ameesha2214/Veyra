"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useOpenTx } from "@/components/Shell";
import { Dialog, TxRow } from "@/components/ui";
import { acted, upsert } from "@/lib/actions";
import { spendOf } from "@/lib/engine";
import { alertText, askForNotices, browserNotice, noticesOnHere, openAlerts } from "@/lib/notices";
import { useVeyra } from "@/lib/store";
import type { Alert } from "@/lib/types";
import { fmt, fmtDate, fmtMonth, monthOf } from "@/lib/util";

export default function Notifications() {
  const { data, settings, today, commit, say } = useVeyra();
  const openTx = useOpenTx();
  const [open, setOpen] = useState<Alert | null>(null);
  const list = openAlerts(data);
  const [fresh] = useState(() => new Set(list.filter((a) => !a.read_at).map((a) => a.id)));
  useEffect(() => {
    const unread = data.alerts.filter((a) => !a.read_at);
    if (unread.length) commit([upsert("alerts", unread.map((a) => ({ ...a, read_at: new Date().toISOString() })))]);
  }, [data.alerts, commit]);
  // Deleted ones are only hidden, so the same limit does not notify twice in a month.
  const drop = (rows: Alert[]) => {
    commit([upsert("alerts", rows.map((a) => ({ ...a, dismissed_at: new Date().toISOString() })))]);
    say(rows.length === 1 ? "Notification deleted." : `${rows.length} notifications deleted.`, () => commit([upsert("alerts", rows)]));
  };
  async function turnOn() {
    const problem = await askForNotices();
    if (problem) return say(problem);
    commit([upsert("settings", [{ ...settings, browser_alerts: true }])]);
    list.filter((a) => a.month === monthOf(today)).reverse().forEach((a) => void browserNotice(data, a));
    say("Notifications are on for this device.");
  }
  const cat = open && data.categories.find((c) => c.id === open.category_id);
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <div className="row between"><h1>Notifications</h1><div className="row">{list.length > 1 && <button className="link" onClick={() => drop(list)}>Delete all</button>}<Link href="/settings">Mute or snooze</Link></div></div>
      {!(settings.browser_alerts && noticesOnHere()) && <section className="sheet row between"><p className="grow">Get a notification on this device when you reach a limit or go over budget.</p><button className="btn" onClick={() => void turnOn()}>Turn on</button></section>}
      {!list.length && <p className="sheet">No notifications. You will hear from Veyra when a category reaches 70% and 90% of its limit, when it goes over, and when your whole budget is nearly used or over.</p>}
      {list.map((a) => <section key={a.id} className={`note tight ${a.threshold === 70 ? "warning" : "bad"}`}>
        <div className="row between" style={{ flexWrap: "nowrap", alignItems: "start" }}><strong>{alertText(data, a)}</strong>{fresh.has(a.id) && <span className="tag o">New</span>}</div>
        <p>{fmt(a.spent)} spent of {fmt(a.limit_amount)}.</p>
        <p className="small">Sent {fmtDate(a.created_at.slice(0, 10))}, using records up to {fmtDate(a.data_as_of)}</p>
        <div className="row">
          {a.month === monthOf(today) && <Link className="btn plain" href="/budget" onClick={() => commit(acted(data, [a.category_id]))}>See how to cut down</Link>}
          <button className="btn plain" onClick={() => { commit(acted(data, [a.category_id])); setOpen(a); }}>Review expenses</button>
          <button className="link" aria-label={`Delete: ${alertText(data, a)}`} onClick={() => drop([a])}>Delete</button>
        </div>
      </section>)}
      {open && <Dialog title={cat?.name ?? fmtMonth(open.month)} onClose={() => setOpen(null)}>
        <div>{data.transactions.filter((t) => (!open.category_id || t.category_id === open.category_id) && monthOf(t.date) === open.month && spendOf(t) !== 0).sort((a, b) => spendOf(b) - spendOf(a)).slice(0, 50).map((t) => <TxRow key={t.id} tx={t} onOpen={(x) => { setOpen(null); openTx({ tx: x }); }} />)}</div>
        {cat && <button className="btn plain" onClick={() => { commit([upsert("categories", [{ ...cat, muted: true }])]); say(`${cat.name} notifications are muted.`, () => commit([upsert("categories", [cat])])); setOpen(null); }}>Mute {cat.name} notifications</button>}
      </Dialog>}
    </div>
  );
}
