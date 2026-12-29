"use client";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui";
import { useVeyra } from "@/lib/store";
import { spokenValue, type VoiceKind } from "@/lib/voice";

interface Heard { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: Heard) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
const api = () => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const canListen = () => !!api();
const PROBLEM: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in your browser settings.", "service-not-allowed": "Speech is turned off in this browser or device.",
  "no-speech": "Nothing was heard. Tap the microphone and try again.", "audio-capture": "No microphone was found.",
  network: "Your browser's speech service could not be reached. Check your connection, or type instead.", "language-not-supported": "This browser cannot listen in English.",
};
const OK = "veyra:voice-ok";
const told = () => { try { return !!localStorage.getItem(OK); } catch { return false; } };
export const VOICE_NOTE = "Your browser turns speech into text, and may send the sound to its own speech service (Google in Chrome, Microsoft in Edge, Apple in Safari). Veyra never receives or keeps the recording.";

let stopOther: (() => void) | null = null; // only one box listens at a time

/** Listens once. The first use explains where the sound goes and waits for a second tap. */
export function useSpeech(onText: (text: string) => string | null | void, { long = false, hint = "" } = {}) {
  const [on, setOn] = useState(false), [msg, setMsg] = useState("");
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rec = useRef<Recognition | null>(null), handler = useRef(onText);
  handler.current = onText;
  const abort = () => { clearTimeout(quiet.current); const r = rec.current; rec.current = null; if (r) { r.onresult = r.onerror = r.onend = null; r.abort(); } setOn(false); };
  useEffect(() => () => abort(), []);
  function start() {
    const Api = api();
    if (!Api) return setMsg("This browser cannot turn speech into text. Use Chrome, Edge or Safari, or type instead.");
    if (!told()) { try { localStorage.setItem(OK, "1"); } catch { /* it will be shown again */ } return setMsg(`${VOICE_NOTE} Tap again to speak.`); }
    stopOther?.();
    const r = new Api();
    let text = "", failed = "";
    r.lang = "en-IN"; r.interimResults = true; r.maxAlternatives = 1;
    // Long entries allow pauses between records. Android repeats itself in this mode, so there it stops at the first pause.
    r.continuous = long && !/android/i.test(navigator.userAgent);
    r.onresult = (e) => { 
      const parts = Array.from(e.results, (x) => x[0].transcript.trim()).filter(Boolean);
      text = parts.join(r.continuous ? ", " : " ").replace(/([,.])\s*,/g, "$1").replace(/\s+/g, " ").trim(); setMsg(text);
      if (r.continuous) { clearTimeout(quiet.current); quiet.current = setTimeout(() => r.stop(), 3000); }
    };
    r.onerror = (e) => { failed = PROBLEM[e.error] ?? "Speech did not work this time. Try again, or type instead."; };
    r.onend = () => {
      clearTimeout(quiet.current); rec.current = null; stopOther = null; setOn(false);
      setMsg(text ? handler.current(text) ?? "" : failed || PROBLEM["no-speech"]);
    };
    rec.current = r;
    stopOther = () => { abort(); setMsg(""); };
    try { r.start(); setOn(true); setMsg(hint ? `Listening… Say ${hint}.` : "Listening…"); } catch { abort(); setMsg(PROBLEM.network); }
  }
  return { on, msg, start, toggle: () => (on ? rec.current?.stop() : start()) };
}

const WRONG: Partial<Record<VoiceKind, string>> & { text: string } = { text: "a word or name", amount: "an amount, such as “five hundred”", percent: "a percentage from 0 to 100", digits: "the digits, such as “four three two one”", date: "a date, such as “yesterday”", due: "a date, such as “5th January”", currency: "a currency, such as “dollars”" };
export interface MicProps { label: string; kind?: VoiceKind; max?: number; onText: (v: string) => void }
/** The microphone beside a text box. */
export function Mic({ label, kind = "text", max, onText }: MicProps) {
  const { today } = useVeyra();
  const { on, msg, toggle } = useSpeech((said) => {
    const v = spokenValue(kind, said, today);
    if (v === null) return `Heard “${said}”, but not ${WRONG[kind]}.`;
    onText(max ? v.slice(0, max) : v);
  }, { hint: WRONG[kind] });
  if (!canListen()) return null;
  return <>
    <button type="button" className="mic" aria-pressed={on} aria-label={`Speak: ${label}`} title={on ? "Stop listening" : "Speak instead of typing"} onClick={toggle}><Icon name="mic" /></button>
    {msg && <small className="mic-msg" role="status">{msg}</small>}
  </>;
}
