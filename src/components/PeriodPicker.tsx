"use client";
import { useState } from "react";
import { Dialog, Icon } from "./ui";
import { daysWithRecords, monthsWithRecords, type Period, type Unit } from "@/lib/periods";
import { useVeyra } from "@/lib/store";
import { addMonths, daysInMonth, fmtDate, fmtDay, fmtMonth, fmtMonthShort, monthOf, weekStart } from "@/lib/util";

const pad = (n: number) => String(n).padStart(2, "0");
/** Last month, this month, and a calendar that only opens on days with records. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const { data, today } = useVeyra();
  const [open, setOpen] = useState(false);
  const now = monthOf(today), before = addMonths(now, -1);
  const months = monthsWithRecords(data, today);
  const other = value.day !== null || (value.month !== now && value.month !== before);
  const box = (m: string, enabled: boolean) => <button key={m} className="seg" aria-pressed={!other && value.month === m} disabled={!enabled} title={enabled ? undefined : `Nothing recorded in ${fmtMonth(m)}`} onClick={() => onChange({ month: m, day: null })}>{fmtMonthShort(m)}</button>;
  return (
    <div className="segs" role="group" aria-label="Period">
      {box(before, months.has(before))}{box(now, true)}
      <button className="seg" aria-pressed={other} aria-label={other ? `Calendar, showing ${value.day ? fmtDate(value.day) : fmtMonth(value.month)}` : "Choose from calendar"} onClick={() => setOpen(true)}><Icon name="calendar" />{other && (value.day ? fmtDay(value.day) : fmtMonthShort(value.month))}</button>
      {open && <Calendar value={value} onClose={() => setOpen(false)} onPick={(p) => { onChange(p); setOpen(false); }} />}
    </div>
  );
}

function Calendar({ value, onPick, onClose }: { value: Period; onPick: (p: Period) => void; onClose: () => void }) {
  const { data, today } = useVeyra();
  const days = daysWithRecords(data, today), months = monthsWithRecords(data, today);
  const years = [...new Set([...months].map((m) => m.slice(0, 4)))].sort();
  const [year, setYear] = useState(years.includes(value.month.slice(0, 4)) ? value.month.slice(0, 4) : years.at(-1) ?? today.slice(0, 4));
  const [month, setMonth] = useState<string | null>(months.has(value.month) ? value.month : null);
  const lead = month ? (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const first = [...days].sort()[0];
  return (
    <Dialog title="Choose a period" onClose={onClose}>
      {!months.size ? <p>Nothing is recorded yet. Dates open up here as you add spending.</p> : <>
        <p className="soft small">{first ? `Records start on ${fmtDate(first)}. ` : ""}Dates without records cannot be chosen.</p>
        <div className="segs" role="group" aria-label="Year">{years.map((y) => <button key={y} className="seg" aria-pressed={y === year} onClick={() => { setYear(y); setMonth(null); }}>{y}</button>)}</div>
        <div className="cal months" role="group" aria-label={`Months in ${year}`}>{Array.from({ length: 12 }, (_, i) => `${year}-${pad(i + 1)}`).map((m) => <button key={m} disabled={!months.has(m)} aria-pressed={m === month} aria-label={fmtMonth(m)} onClick={() => setMonth(m)}>{fmtMonthShort(m).split(" ")[0]}</button>)}</div>
        {month && <>
          <button className="btn" onClick={() => onPick({ month, day: null })}>Show all of {fmtMonth(month)}</button>
          <div className="cal days" role="group" aria-label={`Days in ${fmtMonth(month)}`}>
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} aria-hidden="true">{d}</span>)}
            {Array.from({ length: lead }, (_, i) => <i key={i} />)}
            {Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${pad(i + 1)}`).map((d) => <button key={d} disabled={!days.has(d)} aria-pressed={d === value.day} aria-label={fmtDate(d)} onClick={() => onPick({ month, day: d })}>{+d.slice(8)}</button>)}
          </div>
        </>}
      </>}
    </Dialog>
  );
}

export const UnitSwitch = ({ unit, onChange }: { unit: Unit; onChange: (u: Unit) => void }) => (
  <div className="segs" role="group" aria-label="Show by">{(["month", "week"] as const).map((u) => <button key={u} type="button" className="seg" aria-pressed={u === unit} onClick={() => onChange(u)}>{u === "month" ? "Monthly" : "Weekly"}</button>)}</div>
);
export const rangeText = (from: string, to: string, unit: Unit) => (unit === "month" ? fmtMonth(monthOf(from)) : `${fmtDay(weekStart(from))} to ${fmtDate(to)}`);
