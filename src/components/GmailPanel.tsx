"use client";
import { useRef, useState } from "react";
import { Dialog } from "./ui";
import { remove, upsert } from "@/lib/actions";
import { GMAIL_SCOPE, READER, claimAccount, fetchByIds, fetchMails, gmailAddress, ingestMails, rereadMails, waitingIds, type NewAccount } from "@/lib/gmail";
import { GoogleError, PER_MINUTE, UNITS, windowError } from "@/lib/google";
import { useVeyra } from "@/lib/store";
import type { Mailbox } from "@/lib/types";
import { addDays, applyOps, localDate, newRow, stableId } from "@/lib/util";

interface TokenClient { requestAccessToken(o?: { prompt?: string; login_hint?: string }): void }
interface OAuth {
  initTokenClient(o: { client_id: string; scope: string; include_granted_scopes: boolean; callback: (r: { access_token?: string; expires_in?: number; scope?: string; error?: string }) => void; error_callback: (e?: { type?: string }) => void }): TokenClient;
  revoke(token: string, done: () => void): void;
}
declare global { interface Window { google?: { accounts: { oauth2: OAuth } } } }
const CLIENT = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
// Keys to Gmail live in this tab's memory only, one per address. They are never saved and never sent to Veyra's server.
const tokens = new Map<string, { value: string; until: number }>();
// Set when Google left the email permission out, so the next try shows the choice again.
let askAgain = false;

const loadGoogle = () => new Promise<OAuth>((ok, fail) => {
  if (window.google) return ok(window.google.accounts.oauth2);
  const s = document.createElement("script");
  s.src = "https://accounts.google.com/gsi/client";
  s.onload = () => ok(window.google!.accounts.oauth2);
  s.onerror = () => { s.remove(); fail(new Error("Google could not be reached. Check your connection and try again.")); };
  document.head.append(s);
});
/** Opens Google's window. With an address it asks for that one; without, the user picks. */
async function askGoogle(email?: string): Promise<{ email: string; value: string }> {
  const kept = email && tokens.get(email);
  if (kept && kept.until > Date.now() + 60_000) return { email, value: kept.value };
  const oauth = await loadGoogle();
  const got = await new Promise<{ value: string; until: number }>((ok, fail) => oauth.initTokenClient({
    // Only reading Gmail is asked for, and nothing granted to Veyra earlier is added to it.
    client_id: CLIENT!, scope: GMAIL_SCOPE, include_granted_scopes: false,
    callback: (r) => (!r.access_token ? fail(windowError(r.error))
      : r.scope !== undefined && !r.scope.split(" ").includes(GMAIL_SCOPE) ? fail(new GoogleError("Google signed you in but did not give permission to read email. Connect again and allow it in Google's window.", "scope_missing", "scope"))
      : ok({ value: r.access_token, until: Date.now() + (r.expires_in ?? 3600) * 1000 })),
    error_callback: (e) => fail(windowError(e?.type)),
  }).requestAccessToken(email && !askAgain ? { prompt: "", login_hint: email } : { prompt: askAgain ? "consent" : "select_account", ...(email ? { login_hint: email } : {}) }));
  const picked = await gmailAddress(got.value);
  if (email && picked !== email) throw new Error(`You picked ${picked} in the Google window. Try again and pick ${email}.`);
  tokens.set(picked, got); askAgain = false;
  return { email: picked, value: got.value };
}

const readMark = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export function GmailPanel() {
  const store = useVeyra();
  const { data, uid, commit, say } = store;
  const latest = useRef(store); latest.current = store;
  const stop = useRef<AbortController | null>(null);
  // The permission window: for a new address, or to allow one again.
  const [ask, setAsk] = useState<Mailbox | "new" | null>(null), [agreed, setAgreed] = useState(false), [picked, setPicked] = useState<string[]>([]);
  const [link, setLink] = useState<Mailbox | null>(null);
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [code, setCode] = useState<{ code: string; url: string | null } | null>(null);
  const [found, setFound] = useState<NewAccount[]>([]), [target, setTarget] = useState<Record<string, string>>({});
  const accounts = data.accounts.filter((a) => a.kind !== "cash");
  const boxes = [...data.mailboxes].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const nameOf = (id: string) => { const a = accounts.find((x) => x.id === id); return a && `${a.name}${a.last4 ? ` ••${a.last4}` : ""}`; };

  const start = (m: Mailbox | "new") => { setAgreed(false); setPicked(m === "new" ? [] : m.account_ids); setError(""); setCode(null); setAsk(m); };
  async function run(work: (ctl: AbortController) => Promise<void>) {
    setError(""); setCode(null); setBusy("Waiting for Google…");
    const ctl = new AbortController(); stop.current = ctl;
    try { await work(ctl); } catch (e) { if (!ctl.signal.aborted) {
      setError((e as Error).message);
      if (e instanceof GoogleError) { setCode({ code: e.code, url: e.fixUrl }); if (e.reason === "scope") askAgain = true; if (e.reason === "expired" || e.reason === "scope") tokens.clear(); }
    } } finally { if (stop.current === ctl) { stop.current = null; setBusy(""); } }
  }
  const allow = (m: Mailbox | "new") => run(async (ctl) => {
    setAsk(null);
    const g = await askGoogle(m === "new" ? undefined : m.email);
    if (ctl.signal.aborted) return;
    const old = latest.current.data.mailboxes.find((x) => x.email === g.email);
    const box: Mailbox = { ...(old ?? { ...newRow(uid, stableId(uid, "mailbox", g.email)), email: g.email, synced_at: null }), account_ids: m === "new" && old ? [...new Set([...old.account_ids, ...picked])] : picked, allowed_at: old?.allowed_at ?? new Date().toISOString() };
    commit([upsert("mailboxes", [box])]);
    await read(box, g.value, ctl);
  });
  const check = (m: Mailbox) => run(async (ctl) => { const g = await askGoogle(m.email); if (!ctl.signal.aborted) await read(m, g.value, ctl); });

  async function read(box: Mailbox, token: string, ctl: AbortController) {
    setBusy(`Looking for payment emails in ${box.email}…`);
    const started = new Date(), to = localDate(started), last = box.synced_at ? new Date(box.synced_at) : null;
    const since = last ? addDays(localDate(last), -1) : addDays(to, -45);
    const { mails, truncated } = await fetchMails(token, since, ctl.signal, (n, t) => setBusy(`Checked ${n} of ${t} emails in ${box.email}…${t * UNITS.email > PER_MINUTE ? ` Google allows about ${PER_MINUTE / UNITS.email} a minute, so this takes about ${Math.ceil((t * UNITS.email) / PER_MINUTE)} minutes. Keep this page open.` : ""}`));
    if (ctl.signal.aborted) return;
    // Payments whose shop could not be read before are looked at once more after Veyra learns to read more emails.
    const seen = `veyra:gmail-reader:${box.id}`, waiting = readMark(seen) === String(READER) ? [] : waitingIds(latest.current.data);
    const again = waiting.length ? await fetchByIds(token, waiting, ctl.signal, (n, t) => setBusy(`Looking again at ${n} of ${t} unclear payments…`)) : [];
    if (ctl.signal.aborted) return;
    // Both steps are worked out on the same records and saved together.
    const now = latest.current.data, re = rereadMails(now, uid, again, box.account_ids);
    try { localStorage.setItem(seen, String(READER)); } catch { /* it will look again next time */ }
    const r = ingestMails(applyOps(now, re.ops), uid, mails.filter((m) => !last || m.date > last), box.account_ids);
    commit([...re.ops, ...r.ops, upsert("mailboxes", [{ ...box, synced_at: started.toISOString() }]),
      upsert("imports", [{ ...newRow(uid, stableId(uid, "gmail", box.email, started.toISOString())), account_id: null, source: "email", file_name: "Gmail", period_start: since, period_end: to, rows_total: mails.length, rows_added: r.found }])]);
    // The same account can turn up in both the old and the new emails.
    const more = [...r.unknown];
    for (const u of re.unknown) { const x = more.findIndex((y) => y.bank === u.bank && y.last4 === u.last4); if (x < 0) more.push(u); else more[x] = { ...u, tx_ids: [...u.tx_ids, ...more[x].tx_ids], clear: [...u.clear, ...more[x].clear] }; }
    setFound((f) => [...f.filter((x) => !more.some((y) => y.bank === x.bank && y.last4 === x.last4)), ...more.map((y) => {
      const x = f.find((z) => z.bank === y.bank && z.last4 === y.last4);
      return x ? { ...y, tx_ids: [...x.tx_ids, ...y.tx_ids], clear: [...x.clear, ...y.clear] } : y;
    })]);
    say(re.fixed ? `${re.fixed} earlier ${re.fixed === 1 ? "payment now has its shop" : "payments now have their shops"}. ${r.found ? `${r.found} new found.` : "No new payment emails."}` : r.found ? `${r.found} payment or bill ${r.found === 1 ? "email" : "emails"} found in ${box.email}.` : `No new payment emails in ${box.email}.`);
    if (truncated) setError("Only the newest 500 matching emails were checked. Older payments may be missing.");
  }
  function off(m: Mailbox) {
    stop.current?.abort();
    const t = tokens.get(m.email);
    if (t) window.google?.accounts.oauth2.revoke(t.value, () => {});
    tokens.delete(m.email);
    commit([upsert("mailboxes", [{ ...m, allowed_at: null }])]);
    say(`Email access to ${m.email} is off. No more emails will be read.`);
  }
  function claim(u: NewAccount, to: string) {
    commit(claimAccount(data, uid, u, accounts.find((a) => a.id === to) ?? null));
    setFound((f) => f.filter((x) => x !== u));
    say(`${u.bank} ••${u.last4} is one of your accounts now.`);
  }
  if (!CLIENT) return <p>Gmail is not set up on this copy of Veyra. Everything else works without it.</p>;
  const choose = <fieldset className="tight" style={{ border: 0, padding: 0, margin: 0 }}>
    <legend style={{ fontWeight: 600 }}>Which accounts send alerts to this address? (optional)</legend>
    {accounts.map((a) => <label key={a.id} className="check"><input type="checkbox" checked={picked.includes(a.id)} onChange={() => setPicked((p) => (p.includes(a.id) ? p.filter((x) => x !== a.id) : [...p, a.id]))} /><span>{nameOf(a.id)}</span></label>)}
    <p className="small soft">Used when an email does not say which account it is about.</p>
  </fieldset>;
  return (
    <div className="tight">
      {!boxes.length && <p>Off. Payments and bills can be picked up from Gmail if you allow it.</p>}
      {boxes.length > 0 && <ul className="ledger">{boxes.map((m) => {
        const names = m.account_ids.map(nameOf).filter(Boolean);
        return <li key={m.id} className="tight"><div><strong className="clip">{m.email}</strong><p className="small soft">{m.allowed_at ? <>On. {m.synced_at ? `Last checked ${when(m.synced_at)}. ` : "Not checked yet. "}Permission given {when(m.allowed_at)}.</> : "Off. Not being read."}{names.length > 0 && ` For ${names.join(", ")}.`}</p></div>
          <div className="row">{m.allowed_at ? <><button className="btn" disabled={!!busy} aria-label={`Check ${m.email}`} onClick={() => void check(m)}>Check for new emails</button>
            <button className="link" disabled={!!busy} aria-label={`Accounts for ${m.email}`} onClick={() => { setPicked(m.account_ids); setLink(m); }}>Accounts</button><button className="link over" aria-label={`Turn off ${m.email}`} onClick={() => off(m)}>Turn off</button></>
            : <><button className="btn plain" disabled={!!busy} aria-label={`Allow ${m.email} again`} onClick={() => start(m)}>Allow again</button><button className="link over" aria-label={`Remove ${m.email}`} onClick={() => { commit([remove("mailboxes", [m.id])]); say(`${m.email} removed. Its records stay.`); }}>Remove</button></>}</div></li>;
      })}</ul>}
      <div className="row"><button className="btn plain" disabled={!!busy} onClick={() => start("new")}>{boxes.length ? "Add another Gmail" : "Connect Gmail"}</button>{busy && <button className="link" onClick={() => { stop.current?.abort(); stop.current = null; setBusy(""); }}>Stop</button>}</div>
      {boxes.some((m) => m.allowed_at) && <p className="small soft">Veyra reads email only when you press the button.</p>}
      {busy && <p role="status">{busy}</p>}{error && <div role="alert" className="tight"><p className="err">{error}</p>
        {code && <p className="small">Google's error code: <code style={{ overflowWrap: "anywhere" }}>{code.code}</code></p>}
        {code?.url && <p className="small"><a href={code.url} target="_blank" rel="noreferrer">Open the Gmail API page in Google Cloud</a></p>}</div>}
      {found.map((u) => {
        const key = `${u.bank} ${u.last4}`, free = accounts.filter((a) => a.kind === u.kind && !a.last4), to = target[key] ?? "new";
        return <section key={key} className="note warning tight" aria-label={`Account ${key}`}>
          <p><strong>Is {u.bank} {u.kind === "card" ? "credit card " : ""}••{u.last4} yours?</strong> {u.tx_ids.length} {u.tx_ids.length === 1 ? "email mentions" : "emails mention"} it. {u.tx_ids.length === 1 ? "It is" : "They are"} not counted until you answer here or under Needs review.</p>
          {free.length > 0 && <select aria-label={`Where ${key} belongs`} value={to} onChange={(e) => setTarget((t) => ({ ...t, [key]: e.target.value }))}><option value="new">Add it as a new account</option>{free.map((a) => <option key={a.id} value={a.id}>It is my {a.name}</option>)}</select>}
          <div className="row"><button className="btn" onClick={() => claim(u, to)}>Yes, it is mine</button><button className="btn plain" onClick={() => setFound((f) => f.filter((x) => x !== u))}>Not now</button></div>
        </section>;
      })}
      {ask && <Dialog title={ask === "new" ? "Allow Veyra to read payment emails?" : `Allow ${ask.email} again?`} onClose={() => setAsk(null)}>
        <div className="prose tight"><p><strong>What is read:</strong> emails from the last 45 days that mention payments, refunds, bills or renewals. Google's permission covers your whole inbox, but Veyra only searches for these.</p><p><strong>Why:</strong> to record the amount, date, shop and account for you.</p><p><strong>What is kept:</strong> those details and your Gmail address. The emails stay in your browser and are never sent to or stored by Veyra.</p><p><strong>Your choice:</strong> Veyra works without this, and you can turn it off at any time. Each Gmail address needs its own permission.</p><p>While Veyra is in testing, Google shows a warning that the app is not verified.</p></div>
        {choose}
        <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span><strong>I allow Veyra to read payment and bill emails from {ask === "new" ? "the Gmail address I pick" : ask.email}.</strong></span></label>
        <div className="row"><button className="btn" disabled={!agreed} onClick={() => void allow(ask)}>Continue to Google</button><button className="btn plain" onClick={() => setAsk(null)}>Not now</button></div>
      </Dialog>}
      {link && <Dialog title={`Accounts for ${link.email}`} onClose={() => setLink(null)}>{choose}
        <button className="btn" onClick={() => { commit([upsert("mailboxes", [{ ...link, account_ids: picked }])]); say("Saved."); setLink(null); }}>Save</button></Dialog>}
    </div>
  );
}
