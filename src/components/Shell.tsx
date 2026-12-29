"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Icon } from "./ui";
import { TxDialog } from "./TxDialog";
import { Welcome } from "./Welcome";
import { canListen } from "./Mic";
import { openAlerts } from "@/lib/notices";
import { useVeyra } from "@/lib/store";
import type { Tx } from "@/lib/types";

type Opening = { tx?: Tx; preset?: Partial<Tx>; speak?: boolean };
type Open = (o: Opening) => void;
const OpenCtx = createContext<Open>(() => {});
export const useOpenTx = () => useContext(OpenCtx);

const NAV = [["/", "Home", "home"], ["/spending", "Spending", "list"], ["", "Add", "plus"], ["/budget", "Budget", "budget"], ["/insights", "Insights", "insight"]] as const;

export function Shell({ children }: { children: ReactNode }) {
  const { data, settings, sync, syncError, retry, loadedAt, backend } = useVeyra();
  const path = usePathname();
  const [open, setOpen] = useState<Opening | null>(null);
  if (!settings.onboarded_at) return <Welcome />;
  const unread = openAlerts(data).filter((a) => !a.read_at).length;
  return (
    <OpenCtx.Provider value={setOpen}>
      <div className="shell">
        <header className="top">
          <Link href="/" className="brand"><img src="/icon.svg" alt="" />Veyra</Link>
          {canListen() && <button className="icon-btn" aria-label="Add by voice" title="Add by voice" onClick={() => setOpen({ speak: true })}><Icon name="mic" /></button>}
          <Link href="/alerts" className="icon-btn" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} title="Notifications"><Icon name="bell" />{unread > 0 && <span className="dot">{unread}</span>}</Link>
          <Link href="/settings" className="icon-btn" aria-label="Menu and settings" title="Settings"><Icon name="menu" /></Link>
        </header>
        <nav className="nav" aria-label="Main">
          {NAV.map(([href, label, icon]) => href
            ? <Link key={label} href={href} aria-current={path === href ? "page" : undefined}><Icon name={icon} />{label}</Link>
            : <button key={label} onClick={() => setOpen({})}><Icon name={icon} />{label}</button>)}
        </nav>
        {sync === "error" && <div className="note bad row between" role="alert" style={{ marginBottom: 18 }}>
          <span>Your latest changes are not saved yet. Keep this page open. Last updated {loadedAt.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}. <span className="small">({syncError})</span></span><button className="btn plain" onClick={retry}>Try again</button>
        </div>}
        <main>{children}</main>
        {backend.mode === "device" && <p className="small soft" style={{ marginTop: 28 }}>Records are kept in this browser only. Clearing its data removes them.</p>}
      </div>
      {open && <TxDialog {...open} onClose={() => setOpen(null)} />}
    </OpenCtx.Provider>
  );
}
