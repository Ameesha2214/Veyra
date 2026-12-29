"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Mic, type MicProps } from "./Mic";
import type { CategoryLine } from "@/lib/engine";
import type { Kind, Tx } from "@/lib/types";
import { useVeyra } from "@/lib/store";
import { fmt, fmtDay } from "@/lib/util";

const PATHS = {
  home: "M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z", list: "M4 6h16M4 12h16M4 18h10", plus: "M12 5v14M5 12h14",
  budget: "M4 20V10M10 20V4M16 20v-7M22 20H2", insight: "M3 17l6-6 4 4 8-9M15 6h6v6", bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  menu: "M4 6h16M4 12h16M4 18h16", calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4", check: "M4 12l5 5L20 6", mic: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
};
export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="stack">
        <div className="row between"><h2 id={id}>{title}</h2><button type="button" className="link" onClick={onClose}>Close</button></div>
        {children}
      </div>
    </dialog>
  );
}

/** Pass mic to let the user speak into a text box as well. The button stays outside the label. */
export function Field({ label, hint, mic, children }: { label: string; hint?: string; mic?: Omit<MicProps, "label">; children: ReactNode }) {
  const body = <><span>{label}</span>{children}{hint && <small className="soft">{hint}</small>}</>;
  return mic ? <div className="field mic-field"><label>{body}</label><Mic label={label} {...mic} /></div> : <label className="field">{body}</label>;
}

export function Meter({ spent, limit, held = 0, label }: { spent: number; limit: number; held?: number; label: string }) {
  const pct = limit > 0 ? (Math.max(0, spent) / limit) * 100 : spent > 0 ? 101 : 0;
  const level = pct > 100 ? "l100" : pct >= 90 ? "l90" : pct >= 70 ? "l70" : "";
  return (
    <div className={`meter ${level}`} role="img" aria-label={`${label}: ${Math.round(pct)}% used`}>
      {held > 0 && <i className="held" style={{ width: `${Math.min(100, pct + (held / Math.max(1, limit)) * 100)}%` }} />}
      <i style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}
export const leftText = (left: number) => (left < 0 ? `${fmt(-left)} over budget` : `${fmt(left)} left`);

export function BudgetLine({ line }: { line: CategoryLine }) {
  return (
    <div className="tight">
      <div className="row between"><h3>{line.category.name}</h3><strong className={`num ${line.left < 0 ? "over" : ""}`}>{leftText(line.left)}</strong></div>
      <Meter spent={line.spent} limit={line.limit} held={line.billsDue} label={line.category.name} />
      <p className="small soft num">{fmt(line.spent)} of {fmt(line.limit)}</p>
      {line.billsDue > 0 && <p className="small">{line.safe >= 0 ? <>{fmt(line.safe)} is safe to spend after {fmt(line.billsDue)} of bills due.</> : <span className="over">Bills due will take this {fmt(-line.safe)} over.</span>}</p>}
    </div>
  );
}

export const KIND_LABEL: Record<Kind, string> = {
  expense: "Expense", emi: "EMI or loan payment", card_bill: "Credit card bill payment", transfer: "Transfer between my accounts",
  withdrawal: "Cash withdrawal", saving: "Saving or investment", refund: "Refund", income: "Money received",
};
export function TxRow({ tx, onOpen }: { tx: Tx; onOpen?: (t: Tx) => void }) {
  const { data } = useVeyra();
  const cat = data.categories.find((c) => c.id === tx.category_id)?.name;
  const acc = data.accounts.find((a) => a.id === tx.account_id)?.name;
  const spend = tx.kind === "expense" || tx.kind === "emi";
  const body = <>
    <b>{tx.merchant}</b>
    <span className={`num ${tx.direction === "in" ? "good" : ""}`}>{tx.direction === "in" ? "+ " : ""}{fmt(tx.amount, tx.currency)}</span>
    <small>{fmtDay(tx.date)}, {spend || tx.kind === "refund" ? cat ?? "Uncategorized" : KIND_LABEL[tx.kind]}, {acc}{tx.refund_of ? ", linked refund" : ""}</small>
    <small className="num">
      {tx.status !== "settled" ? <span className="tag w">{tx.status === "failed" ? "Failed" : "Pending"}</span>
        : tx.currency !== "INR" ? <span className="tag w">Not in totals</span>
        : tx.held ? <span className="tag w">Not counted yet</span>
        : tx.my_share !== null ? `my share ${fmt(tx.my_share)}` : !spend && tx.kind !== "refund" ? "not spending" : ""}
    </small>
  </>;
  return onOpen ? <button className="tx" onClick={() => onOpen(tx)}>{body}</button> : <div className="tx">{body}</div>;
}

export function CategoryOptions({ none = "Uncategorized" }: { none?: string }) {
  const { data } = useVeyra();
  return <><option value="">{none}</option>{data.categories.filter((c) => !c.archived).sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</>;
}
