"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Accounts } from "@/components/Accounts";
import { GmailPanel } from "@/components/GmailPanel";
import { Dialog, Field } from "@/components/ui";
import { upsert } from "@/lib/actions";
import { supabase } from "@/lib/backend";
import { toCsv } from "@/lib/csv";
import { askForNotices, browserNotice, noticesOnHere, openAlerts } from "@/lib/notices";
import { monthOf } from "@/lib/util";
import { useVeyra } from "@/lib/store";
import type { Settings } from "@/lib/types";

const until = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function Pause({ label, muted, snooze, set }: { label: string; muted: boolean; snooze: string | null; set: (muted: boolean, snooze: string | null) => void }) {
  const snoozed = snooze && snooze > new Date().toISOString() ? snooze : null;
  return <select aria-label={label} value={muted ? "mute" : snoozed ? "now" : "on"} onChange={(e) => { const v = e.target.value; if (v !== "now") set(v === "mute", v === "1" || v === "7" ? until(+v) : null); }}>
    <option value="on">On</option>{snoozed && <option value="now">Snoozed until {when(snoozed)}</option>}<option value="1">Snooze for 1 day</option><option value="7">Snooze for 7 days</option><option value="mute">Muted</option></select>;
}

export default function SettingsPage() {
  const { data, settings, today, backend, commit, say, deleteRecords, deleteAccount } = useVeyra();
  const [del, setDel] = useState<"records" | "account" | null>(null), [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const [pw, setPw] = useState("");
  const set = (s: Partial<Settings>) => commit([upsert("settings", [{ ...settings, ...s }])]);

  const [canEmail, setCanEmail] = useState<boolean | null>(null), [sending, setSending] = useState(false);
  useEffect(() => { if (backend.mode === "cloud") fetch("/api/alert-email").then((r) => r.json()).then((r) => setCanEmail(!!r.ready), () => setCanEmail(null)); }, [backend.mode]);
  async function email(on: boolean) {
    if (!on) return set({ email_alerts: false });
    setSending(true);
    try {
      const token = (await supabase!.auth.getSession()).data.session?.access_token;
      const r = await fetch("/api/alert-email", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ hello: true }) });
      if (!r.ok) throw new Error();
      set({ email_alerts: true }); say(`Email alerts are on. A first email is on its way to ${backend.email}.`);
    } catch { say("The first email could not be sent, so email alerts are still off. Try again later."); } finally { setSending(false); }
  }
  async function browser(on: boolean) {
    if (!on) return set({ browser_alerts: false });
    const problem = await askForNotices();
    if (problem) return say(problem);
    set({ browser_alerts: true });
    openAlerts(data).filter((a) => a.month === monthOf(today)).reverse().forEach((a) => void browserNotice(data, a));
  }
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toCsv(data)], { type: "text/csv;charset=utf-8" }));
    a.download = "veyra-records.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function confirmDelete(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg("");
    try {
      if (del === "records") { await deleteRecords(); setMsg("Your spending records have been deleted."); }
      else { await deleteAccount(); setMsg("Your account and all its data have been deleted."); }
      setDel(null); setTyped("");
    } catch (err) { setMsg(`Nothing was deleted. ${(err as Error).message}`); } finally { setBusy(false); }
  }
  return (
    <div className="stack" style={{ maxWidth: 680 }}>
      <h1>Settings</h1>
      {msg && <p className="note" role="alert"><strong>{msg}</strong></p>}
      <section className="sheet stack"><h2>Notifications</h2>
        <div className="limit" style={{ gridTemplateColumns: "minmax(0,1fr) 170px" }}><strong>All notifications</strong><Pause label="All notifications" muted={settings.mute_all} snooze={settings.snooze_until} set={(mute_all, snooze_until) => set({ mute_all, snooze_until })} /></div>
        <label className="check"><input type="checkbox" checked={settings.browser_alerts && noticesOnHere()} onChange={(e) => void browser(e.target.checked)} /><span>Browser notifications<br /><span className="small soft">Shown on this device when a record you add or import crosses a limit. They also stay under the bell until you delete them.</span></span></label>
        {backend.mode === "cloud" ? <label className="check"><input type="checkbox" checked={settings.email_alerts} disabled={sending || (canEmail === false && !settings.email_alerts)} onChange={(e) => void email(e.target.checked)} /><span>Email to {backend.email}<br /><span className="small soft">{canEmail === false ? "Email is not set up on this copy of Veyra yet." : "Sent when a budget reaches 70%, 90% or goes over. The email includes the category name, amount spent and limit."}</span></span></label> : <p className="small soft">Email alerts need an account, so they are off on this device.</p>}
        <details><summary>By category</summary><div className="tight" style={{ paddingTop: 10 }}>{data.categories.filter((c) => !c.archived).map((c) => <div key={c.id} className="limit" style={{ gridTemplateColumns: "minmax(0,1fr) 170px" }}><span>{c.name}</span><Pause label={`${c.name} notifications`} muted={c.muted} snooze={c.snooze_until} set={(muted, snooze_until) => commit([upsert("categories", [{ ...c, muted, snooze_until }])])} /></div>)}</div></details>
      </section>
      <section className="sheet tight"><h2>Gmail</h2><GmailPanel /></section>
      <Accounts />
      <section className="sheet stack"><h2>Your data</h2>
        <div className="row between"><p className="grow">Download every record as a CSV file.</p><button className="btn plain" onClick={download}>Download CSV</button></div>
        <div className="row between"><p className="grow">Delete spending records. Your budgets and categories stay.</p><button className="btn plain over" onClick={() => { setMsg(""); setDel("records"); }}>Delete records</button></div>
        <div className="row between"><p className="grow">{backend.mode === "cloud" ? "Delete your account and everything in it." : "Delete everything stored on this device."}</p><button className="btn plain over" onClick={() => { setMsg(""); setDel("account"); }}>{backend.mode === "cloud" ? "Delete account" : "Delete everything"}</button></div>
        <Link href="/privacy">How Veyra handles your data</Link>
      </section>
      {backend.mode === "cloud" && <section className="sheet stack"><h2>Sign-in</h2>
        <form className="row" style={{ alignItems: "end" }} onSubmit={async (e) => { e.preventDefault(); if (pw.length < 10) return say("Use at least 10 characters."); const { error } = await supabase!.auth.updateUser({ password: pw }); say(error?.message ?? "Password changed."); if (!error) setPw(""); }}><div className="grow"><Field label="New password"><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field></div><button className="btn plain">Change password</button></form>
        <button className="btn plain" onClick={() => void backend.signOut()}>Sign out</button></section>}
      {del && <Dialog title={del === "records" ? "Delete all spending records?" : backend.mode === "cloud" ? "Delete your account?" : "Delete everything?"} onClose={() => setDel(null)}>
        <form className="stack" onSubmit={confirmDelete}>
          <p>{del === "records" ? "This removes every payment, bill, statement record, cash count, alert and suggestion." : "This removes every record, budget and setting."} It happens straight away and cannot be undone.</p>
          <Field label="Type DELETE to confirm"><input autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
          <div className="row"><button className="btn danger" disabled={typed !== "DELETE" || busy}>{busy ? "Deleting…" : "Delete for good"}</button><button type="button" className="btn plain" onClick={() => setDel(null)}>Keep my data</button></div>
        </form></Dialog>}
    </div>
  );
}

