"use client";
import { useState } from "react";
import { useOpenTx } from "./Shell";
import { catchUpSince } from "@/lib/engine";
import { useVeyra } from "@/lib/store";
import { fmtDay } from "@/lib/util";

/** A weekly nudge for people who type their records. "Nothing to add" quiets it for a week on this device. */
export function CatchUp() {
  const { data, uid, today } = useVeyra();
  const open = useOpenTx();
  const key = `veyra:caught-up:${uid}`;
  const [answered, setAnswered] = useState<string | null>(() => { try { return localStorage.getItem(key); } catch { return null; } });
  const since = catchUpSince(data, today, answered);
  if (!since) return null;
  return (
    <section className="note warning tight" aria-label="Weekly update">
      <p><strong>Time for your weekly update.</strong> {data.transactions.length ? `Your latest record is from ${fmtDay(since)}.` : "You have not added any records yet."} Add what you have spent since, so your totals stay right.</p>
      <div className="row"><button className="btn" onClick={() => open({})}>Add expenses</button>
        <button className="btn plain" onClick={() => { try { localStorage.setItem(key, today); } catch { /* it will ask again */ } setAnswered(today); }}>Nothing to add</button></div>
    </section>
  );
}
