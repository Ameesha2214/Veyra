"use client";
import { useState } from "react";
import { rangeText } from "./PeriodPicker";
import { rangeOf, split, type Period, type Unit } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import { fmt } from "@/lib/util";

const point = (turn: number, r: number) => `${(100 + r * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(100 - r * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;
export function Pie({ period, unit }: { period: Period; unit: Unit }) {
  const { data, today } = useVeyra();
  const [on, setOn] = useState<string | null>(null);
  const { from, to } = rangeOf(data, period, unit, today);
  const { slices, total } = split(data, from, to);
  if (!total) return <p>Nothing was spent in {rangeText(from, to, unit)}.</p>;
  let start = 0;
  const parts = slices.map((s) => { const a = start; start += s.amount / total; return { ...s, a, b: start, share: s.amount / total, color: s.slot ? `var(--cat-${s.slot})` : s.key === "none" ? "var(--cat-none)" : "var(--cat-rest)" }; });
  const pct = (x: number) => (x < .01 ? "<1%" : `${Math.round(x * 100)}%`);
  return (
    <div className="pie">
      <svg viewBox="0 0 200 200" role="img" aria-label={`Spending in ${rangeText(from, to, unit)}: ${parts.map((p) => `${p.name} ${pct(p.share)}`).join(", ")}`}>
        {parts.map((p) => p.share > .9999
          ? <circle key={p.key} cx="100" cy="100" r="96" fill={p.color} />
          : <path key={p.key} d={`M100 100L${point(p.a, 96)}A96 96 0 ${p.share > .5 ? 1 : 0} 1 ${point(p.b, 96)}Z`} fill={p.color} stroke="var(--sheet)" strokeWidth="2" strokeLinejoin="round" opacity={on && on !== p.key ? .35 : 1} onPointerEnter={() => setOn(p.key)} onPointerLeave={() => setOn(null)}><title>{`${p.name}: ${fmt(p.amount)}, ${pct(p.share)}`}</title></path>)}
      </svg>
      <div><p>{rangeText(from, to, unit)}</p><p className="num" style={{ fontSize: "1.5rem", fontWeight: 700 }}>{fmt(total)}</p>
        <ul>{[...parts].sort((a, b) => b.amount - a.amount).map((p) => <li key={p.key} className={on === p.key ? "on" : ""} onPointerEnter={() => setOn(p.key)} onPointerLeave={() => setOn(null)}><i style={{ background: p.color }} /><span className="grow">{p.name}</span><span className="num">{fmt(p.amount)}</span><span className="num soft">{pct(p.share)}</span></li>)}</ul></div>
    </div>
  );
}
