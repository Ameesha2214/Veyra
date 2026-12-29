"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Intro } from "./Intro";
import { Field } from "./ui";
import { farewell, supabase } from "@/lib/backend";

export function SignIn() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string>) => { setBusy(true); setMsg(""); try { setMsg(await fn()); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); } };
  const explain = (m: string) => (/signups? not allowed|signups? (is|are) disabled/i.test(m) ? "Veyra is open to invited testers only for now." : m);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (mode === "in") { const { error } = await supabase!.auth.signInWithPassword({ email, password }); return error ? explain(error.message) : ""; }
      if (password.length < 10) return "Use a password of at least 10 characters.";
      const { data, error } = await supabase!.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } });
      return error ? explain(error.message) : data.session ? "" : "Check your email to confirm your address.";
    });
  };
  const link = () => run(async () => {
    if (!email) return "Enter your email address first.";
    const { error } = await supabase!.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin, shouldCreateUser: false } });
    return error ? explain(error.message) : "Check your email for a sign-in link.";
  });
  return (
    <Intro title="Make your salary last all month" text="See what is safe to spend today, and get a nudge before a budget runs out.">
      {farewell.shown && <p role="status" className="note">Your account and all its data have been deleted.</p>}
      <h2>{mode === "in" ? "Welcome back" : "Create your account"}</h2>
      <form className="stack" onSubmit={submit}>
        <Field label="Email"><input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {msg && <p role="alert" className="note">{msg}</p>}
        <button className="btn" disabled={busy}>{mode === "in" ? "Sign in" : "Create account"}</button>
      </form>
      <div className="row between"><button className="link" onClick={() => { setMode(mode === "in" ? "up" : "in"); setMsg(""); }}>{mode === "in" ? "Create an account" : "I have an account"}</button>{mode === "in" && <button className="link" disabled={busy} onClick={link}>Email me a sign-in link</button>}</div>
      <p className="soft">Veyra never asks for bank passwords, PINs or OTPs. <Link href="/privacy">How your data is handled</Link></p>
    </Intro>
  );
}
