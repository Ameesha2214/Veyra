"use client";
import { useEffect, useRef, useState } from "react";
import { rangeText } from "./PeriodPicker";
import { spendOf } from "@/lib/engine";
import { incomeOf, rangeOf, runningTotal, type Period, type Unit } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import { addDays, daysBetween, fmt, fmtDay, monthOf } from "@/lib/util";

const short = (p: number) => {
  const r = p / 100, f = (n: number, u: string) => `₹${Number(n.toFixed(1))}${u}`;
  return Math.abs(r) >= 1e7 ? f(r / 1e7, "Cr") : Math.abs(r) >= 1e5 ? f(r / 1e5, "L") : Math.abs(r) >= 1000 ? f(r / 1000, "K") : `₹${Math.round(r)}`;
};
function ticks(max: number): number[] {
  const raw = Math.max(max, 100_00) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  return Array.from({ length: Math.ceil(Math.max(max, 1) / step) + 1 }, (_, i) => i * step);
}
const H = 280, L = 52, R = 12, T = 14, B = 28;

export function LineGraph({ period, unit }: { period: Period; unit: Unit }) {
  const { data, today } = useVeyra();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600), [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const { from, to, prevFrom, prevTo } = rangeOf(data, period, unit, today);
  useEffect(() => setAt(null), [from, unit]);
  const spent = runningTotal(data, from, to, today, spendOf), income = runningTotal(data, from, to, today, incomeOf);
  const before = runningTotal(data, prevFrom, prevTo, today, spendOf);
  const lastName = unit === "month" ? "last month" : "last week", isNow = unit === "month" ? monthOf(today) === monthOf(from) : today >= from && today <= to;
  const prevName = isNow ? `Spent ${lastName}` : `Spent the ${unit} before`;
  const series = [
    { key: "before", name: prevName, color: "var(--line-before)", v: before, dash: "5 5" },
    { key: "income", name: "Income", color: "var(--line-income)", v: income, dash: undefined },
    { key: "spent", name: "Spent", color: "var(--line-spent)", v: spent, dash: undefined },
  ];
  const n = Math.max(daysBetween(from, to) + 1, before.length);
  const marks = ticks(Math.max(0, ...series.flatMap((s) => s.v)) / 1);
  const top = marks.at(-1)!, low = Math.min(0, ...series.flatMap((s) => s.v));
  const x = (i: number) => L + (i / (n - 1)) * (w - L - R), y = (v: number) => T + (1 - (v - low) / (top - low)) * (H - T - B);
  const label = (i: number) => (unit === "week" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i] : String(i + 1));
  const every = unit === "week" ? 1 : w < 480 ? 7 : 3;
  const shown = at ?? Math.max(0, spent.length - 1);
  const move = (clientX: number, r: DOMRect) => setAt(Math.min(n - 1, Math.max(0, Math.round(((clientX - r.left - L) / (w - L - R)) * (n - 1)))));
  const val = (v: number[]) => (v[shown] === undefined ? null : v[shown]);
  const diff = val(spent) !== null && val(before) !== null ? val(spent)! - val(before)! : null;
  if (!series.some((s) => s.v.some((v) => v !== 0))) return <div ref={box}><p>Nothing was recorded for {rangeText(from, to, unit)} or the {unit} before.</p></div>;
  return (
    <div ref={box} className="tight">
      <div className="readout" aria-live="polite">
        <strong>{unit === "week" ? `${label(shown)}${shown < daysBetween(from, to) + 1 ? `, ${fmtDay(addDays(from, shown))}` : ""}` : `Up to day ${shown + 1}`}</strong>
        {[...series].reverse().map((s) => <span key={s.key} className="key"><svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" stroke={s.color} strokeWidth="3" strokeDasharray={s.dash && "5 4"} /></svg>{s.name} <b className="num">{val(s.v) === null ? "–" : fmt(val(s.v)!)}</b></span>)}
      </div>
      <svg width={w} height={H} role="img" tabIndex={0} className="graph" aria-label={`Running total for ${rangeText(from, to, unit)}. Spent ${fmt(spent.at(-1) ?? 0)}, income ${fmt(income.at(-1) ?? 0)}, ${prevName.toLowerCase()} ${fmt(before.at(-1) ?? 0)}. Use the arrow keys to move by day.`}
        onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())} onPointerDown={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())} onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }}
        onKeyDown={(e) => { const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (by) { e.preventDefault(); setAt(Math.min(n - 1, Math.max(0, shown + by))); } }}>
        {marks.map((m) => <g key={m}><path d={`M${L} ${y(m)}H${w - R}`} stroke="var(--rule)" /><text x={L - 8} y={y(m) + 4} textAnchor="end">{short(m)}</text></g>)}
        {Array.from({ length: n }, (_, i) => i).filter((i) => i % every === 0).map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor="middle">{label(i)}</text>)}
        <path d={`M${x(shown)} ${T}V${H - B}`} stroke="var(--soft)" strokeWidth="1" opacity={at === null ? 0 : .7} />
        {series.map((s) => s.v.length > 0 && <path key={s.key} d={s.v.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("")} fill="none" stroke={s.color} strokeWidth={s.key === "before" ? 2 : 2.5} strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />)}
        {series.map((s) => val(s.v) !== null && <circle key={s.key} cx={x(shown)} cy={y(val(s.v)!)} r="5" fill={s.color} stroke="var(--sheet)" strokeWidth="2" />)}
      </svg>
      {diff !== null && before.some(Boolean) && <p><strong>{diff === 0 ? `The same as by this point the ${unit} before.` : `${fmt(Math.abs(diff))} ${diff > 0 ? "more" : "less"} spent than by this point ${isNow ? lastName : `the ${unit} before`}.`}</strong></p>}
      <details><summary>See the numbers</summary><div className="scroll"><table><thead><tr><th>{unit === "week" ? "Day" : "Day of month"}</th>{[...series].reverse().map((s) => <th key={s.key} className="num">{s.name}</th>)}</tr></thead>
        <tbody>{Array.from({ length: n }, (_, i) => <tr key={i}><td>{label(i)}</td>{[...series].reverse().map((s) => <td key={s.key} className="num">{s.v[i] === undefined ? "–" : fmt(s.v[i])}</td>)}</tr>)}</tbody></table></div></details>
    </div>
  );
}
