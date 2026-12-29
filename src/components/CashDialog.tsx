"use client";
import { useState } from "react";
import { Dialog, Field } from "./ui";
import { countCash } from "@/lib/actions";
import { useVeyra } from "@/lib/store";
import { parseAmountOrZero } from "@/lib/util";

export function CashDialog({ onClose }: { onClose: () => void }) {
  const { uid, today, commit, say } = useVeyra();
  const [v, setV] = useState(""), [error, setError] = useState("");
  return (
    <Dialog title="Correct cash in hand" onClose={onClose}>
      <form className="stack" onSubmit={(e) => {
        e.preventDefault();
        const amount = parseAmountOrZero(v);
        if (amount === null) return setError("Enter an amount, such as 1500.");
        commit(countCash(uid, today, amount)); say("Cash in hand updated."); onClose();
      }}>
        <Field label="Cash you have right now (₹)" hint="This does not count as spending." mic={{ kind: "amount", onText: setV }}><input inputMode="decimal" autoFocus value={v} onChange={(e) => setV(e.target.value)} /></Field>
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn">Save</button>
      </form>
    </Dialog>
  );
}
