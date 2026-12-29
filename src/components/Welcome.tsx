"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Intro } from "./Intro";
import { Field } from "./ui";
import { countCash, upsert } from "@/lib/actions";
import { farewell } from "@/lib/backend";
import { useVeyra } from "@/lib/store";
import type { Method } from "@/lib/types";
import { parseAmountOrZero } from "@/lib/util";

const METHODS: [Method, string, string][] = [
  ["manual", "Type or say it", "Add expenses and cash yourself, by typing or by speaking in English. Everything in Veyra works with this alone."],
  ["statement", "HDFC statement PDF", "Your browser opens the file. The PDF and its password are never uploaded or kept."],
  ["email", "Gmail", "Veyra looks for payment and bill emails when you ask it to. You connect it later in Settings, and can turn it off at any time."],
];
export function Welcome() {
  const { settings, uid, today, commit } = useVeyra();
  const router = useRouter();
  const [picked, setPicked] = useState<Method[]>(["manual"]);
  const [cash, setCash] = useState(""), [error, setError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!picked.length) return setError("Choose at least one way to add spending.");
    const amount = cash.trim() ? parseAmountOrZero(cash) : null;
    if (cash.trim() && amount === null) return setError("Enter your cash as a number, such as 1500.");
    commit([upsert("settings", [{ ...settings, methods: picked, onboarded_at: new Date().toISOString() }]), ...(amount !== null ? countCash(uid, today, amount) : [])]);
    farewell.shown = false;
    router.push("/budget");
  };
  return (
    <Intro title="Make your salary last all month" text="Two quick steps: pick how you add spending, then set a budget.">
      {farewell.shown && <p role="status" className="note">Everything stored on this device has been deleted.</p>}
      <h2>How do you want to add your spending?</h2>
      <form className="stack" onSubmit={submit}>
        <fieldset className="sheet"><legend className="vh">Ways to add spending</legend>
          {METHODS.map(([m, name, why]) => <label key={m} className="check"><input type="checkbox" checked={picked.includes(m)} onChange={() => setPicked((p) => (p.includes(m) ? p.filter((x) => x !== m) : [...p, m]))} /><span><strong>{name}</strong><br /><span className="soft">{why}</span></span></label>)}
        </fieldset>
        <p className="soft">Choose any mix. You can change this later.</p>
        <Field label="Cash you have right now (₹, optional)" hint="Veyra keeps track of it from here." mic={{ kind: "amount", onText: setCash }}><input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} /></Field>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row"><button className="btn">Next: set a budget</button><Link href="/privacy">How your data is handled</Link></div>
      </form>
    </Intro>
  );
}
