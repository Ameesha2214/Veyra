"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cloudBackend, deviceBackend, farewell, supabase, type Backend } from "./backend";
import { dueAlerts, followUps } from "./engine";
import { starterOps, upsert } from "./actions";
import { emptyData, type Alert, type Data, type Op, type Settings } from "./types";
import { alertText, browserNotice } from "./notices";
import { applyOps, localDate } from "./util";

type Sync = "saved" | "saving" | "error";
interface Toast { text: string; undo?: () => void; alert?: number }
interface Store {
  data: Data; settings: Settings; uid: string; today: string; backend: Backend;
  sync: Sync; syncError: string; loadedAt: Date;
  commit: (ops: Op[]) => void;
  say: (text: string, undo?: () => void) => void;
  retry: () => void; reload: () => Promise<void>;
  deleteRecords: () => Promise<void>; deleteAccount: () => Promise<void>;
}
const Ctx = createContext<Store | null>(null);
export const useVeyra = () => useContext(Ctx)!;

/** Email goes out through our server, which looks the alert up again and only writes to its owner. */
async function emailNotice(alerts: Alert[]) {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!token) return;
  await fetch("/api/alert-email", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ ids: alerts.map((a) => a.id) }) }).catch(() => {});
}

export function VeyraProvider({ children, signIn, splash }: { children: ReactNode; signIn: ReactNode; splash: ReactNode }) {
  const [backend, setBackend] = useState<Backend | null | undefined>(undefined);
  useEffect(() => {
    if (!supabase) { setBackend(deviceBackend); return; }
    const sb = supabase;
    const { data } = sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN") farewell.shown = false;
      setBackend((old) => (session ? (old?.uid === session.user.id ? old : cloudBackend(sb, session.user.id, session.user.email ?? null)) : null));
    });
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => { void navigator.serviceWorker?.register("/sw.js").catch(() => {}); }, []);
  if (backend === undefined) return splash;
  if (backend === null) return signIn;
  return <Loaded key={backend.uid} backend={backend} splash={splash}>{children}</Loaded>;
}

function Loaded({ backend, splash, children }: { backend: Backend; splash: ReactNode; children: ReactNode }) {
  const [data, setData] = useState<Data | null>(null);
  const ref = useRef<Data>(emptyData());
  const [sync, setSync] = useState<Sync>("saved");
  const [syncError, setSyncError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loadedAt, setLoadedAt] = useState(new Date());
  const [toast, setToast] = useState<Toast | null>(null);
  const [today, setToday] = useState(() => localDate(new Date()));
  const queue = useRef<Op[][]>([]);
  const mails = useRef<Alert[]>([]);
  const busy = useRef(false);
  const version = useRef(0); // goes up with every change
  const loading = useRef<Promise<void> | null>(null);

  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setSync("saving");
    try {
      while (queue.current.length) {
        const batch = queue.current[0];
        await backend.push(batch);
        if (queue.current[0] === batch) queue.current.shift();
      }
      setSync("saved"); setSyncError("");
      if (mails.current.length) void emailNotice(mails.current.splice(0));
    } catch (e) {
      setSync("error"); setSyncError((e as Error).message);
    } finally { busy.current = false; }
  }, [backend]);

  const commit = useCallback((ops: Op[]) => {
    const now = new Date();
    let next = applyOps(ref.current, ops);
    const extra = followUps(next, now);
    next = applyOps(next, extra);
    const alerts = dueAlerts(next, now);
    const alertOps = alerts.length ? [upsert("alerts", alerts)] : [];
    next = applyOps(next, alertOps);
    const all = [...ops, ...extra, ...alertOps];
    if (!all.length) return;
    version.current++;
    ref.current = next;
    setData(next);
    queue.current.push(all);
    const fresh = alerts.filter((a) => !a.superseded), s = next.settings[0];
    if (s?.browser_alerts) fresh.forEach((a) => void browserNotice(next, a));
    if (s?.email_alerts) mails.current.push(...fresh);
    if (fresh[0]) setToast({ text: `${alertText(next, fresh[0])}.${fresh.length > 1 ? ` ${fresh.length - 1} more under the bell.` : ""}`, alert: Date.now() });
    void flush();
  }, [flush]);

  const reload = useCallback(() => {
    // One load at a time, and never one that began before the latest change: it would bring old data back.
    loading.current ??= (async () => {
      for (;;) {
        while (busy.current) await new Promise((r) => setTimeout(r, 50));
        if (queue.current.length) return; // never replace unsaved work
        const began = version.current;
        let d = await backend.load();
        if (version.current !== began) continue;
        if (!d.settings.length) {
          await backend.push(starterOps(backend.uid));
          d = await backend.load();
          if (version.current !== began) continue;
        }
        ref.current = d;
        setData(d); setLoadedAt(new Date()); setLoadError("");
        commit([]);
        return;
      }
    })().finally(() => { loading.current = null; });
    return loading.current;
  }, [backend, commit]);

  const tryLoad = useCallback(() => { reload().catch((e: Error) => setLoadError(e.message)); }, [reload]);
  useEffect(tryLoad, [tryLoad]);

  // Pick up changes from other devices or tabs, a new day, and snoozes that have ended.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      setToday(localDate(new Date()));
      if (queue.current.length) void flush();
      else if (!busy.current) reload().catch(() => setSyncError("Could not refresh."));
    };
    const onStorage = (e: StorageEvent) => { if (backend.mode === "device" && e.key === "veyra:data") refresh(); };
    const guard = (e: BeforeUnloadEvent) => { if (queue.current.length) e.preventDefault(); };
    const timer = setInterval(() => { setToday(localDate(new Date())); if (ref.current.settings.length) commit([]); }, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("storage", onStorage);
    window.addEventListener("beforeunload", guard);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("beforeunload", guard);
    };
  }, [backend, flush, reload, commit]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const value = useMemo<Store | null>(() => data && data.settings[0] ? {
    data, settings: data.settings[0], uid: backend.uid, today, backend, sync, syncError, loadedAt, commit, reload,
    // A budget warning raised by the same action must not be replaced by "Saved."
    say: (text, undo) => setToast((t) => (t?.alert && Date.now() - t.alert < 1000 ? { text: `${text} ${t.text}`, undo } : { text, undo })),
    retry: () => void flush(),
    deleteRecords: async () => {
      await settle(busy); queue.current = []; mails.current = [];
      await backend.deleteRecords(); version.current++; await reload();
    },
    deleteAccount: async () => {
      await settle(busy); queue.current = []; mails.current = [];
      await backend.deleteAccount(); version.current++;
      if (backend.mode === "device") await reload();
    },
  } : null, [data, backend, today, sync, syncError, loadedAt, commit, reload, flush]);

  if (!value) return loadError
    ? <main className="center"><h1>Your records could not be loaded</h1><p>{loadError}</p><button className="btn" onClick={tryLoad}>Try again</button></main>
    : splash;
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toast-area" role="status" aria-live="polite">
        {toast && <div className="toast"><span>{toast.text}</span>{toast.undo && <button onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>}</div>}
      </div>
    </Ctx.Provider>
  );
}
/** Waits for a save that is already on its way, so it cannot land after a delete. */
async function settle(busy: { current: boolean }) { while (busy.current) await new Promise((r) => setTimeout(r, 50)); }
