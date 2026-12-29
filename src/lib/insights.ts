import type { Category, Data, ISODate, Paise, Suggestion, Tx } from "./types";
import { monthSummary, spendOf } from "./engine";
import { addDays, daysInMonth, fmt, monthOf, newRow, stableId, weekStart } from "./util";

const between = (d: Data, a: ISODate, b: ISODate) => d.transactions.filter((t) => t.date >= a && t.date <= b && spendOf(t) !== 0);
const total = (t: Tx[]) => t.reduce((s, x) => s + spendOf(x), 0);

export interface WeekChange { category: Category | null; now: Paise; before: Paise; diff: Paise; purchases: Tx[] }
export interface WeekView {
  start: ISODate; end: ISODate; prevStart: ISODate; prevEnd: ISODate;
  now: Paise; before: Paise; enough: boolean; changes: WeekChange[];
}
/** This week so far against the same days last week, so a half week is never compared with a full one. */
export function compareWeeks(d: Data, today: ISODate): WeekView {
  const start = weekStart(today), prevStart = addDays(start, -7), prevEnd = addDays(today, -7);
  const a = between(d, start, today), b = between(d, prevStart, prevEnd);
  const ids = new Set([...a, ...b].map((t) => t.category_id));
  const changes = [...ids].map((id): WeekChange => {
    const x = a.filter((t) => t.category_id === id), y = b.filter((t) => t.category_id === id);
    const now = total(x), before = total(y);
    return {
      category: d.categories.find((c) => c.id === id) ?? null, now, before, diff: now - before,
      purchases: [...(now >= before ? x : y)].sort((p, q) => Math.abs(spendOf(q)) - Math.abs(spendOf(p))).slice(0, 3),
    };
  }).filter((c) => c.diff !== 0).sort((p, q) => Math.abs(q.diff) - Math.abs(p.diff));
  return { start, end: today, prevStart, prevEnd, now: total(a), before: total(b), enough: a.length > 0 && b.length > 0, changes };
}

const everyday = (d: Data) => new Map(d.categories.filter((c) => c.is_everyday && !c.is_planned && !c.archived).map((c) => [c.id, c]));

/** One suggestion for the week, built from last week's purchases, or a plain reason why there is none. */
export function weeklySuggestion(d: Data, uid: string, today: ISODate): { suggestion: Suggestion | null; missing: string } {
  const key = weekStart(today);
  const saved = d.suggestions.find((s) => s.kind === "weekly" && s.key === key);
  if (saved) return { suggestion: saved, missing: "" };
  const cats = everyday(d);
  const from = addDays(key, -7), to = addDays(key, -1);
  const bought = (a: ISODate, b: ISODate) => between(d, a, b).filter((t) => t.kind === "expense" && t.category_id && cats.has(t.category_id));
  const last = bought(from, to), earlier = bought(addDays(from, -21), addDays(from, -1));
  if (last.length < 4) return { suggestion: null, missing: "Veyra needs at least four categorised everyday purchases from last week." };
  if (!earlier.length) return { suggestion: null, missing: "Veyra needs purchases from an earlier week to compare with." };
  if (between(d, from, to).filter((t) => !t.category_id).length > last.length)
    return { suggestion: null, missing: "Most of last week's purchases have no category yet. Add categories to get a suggestion." };
  const best = [...cats.values()].map((c) => {
    const list = last.filter((t) => t.category_id === c.id).sort((a, b) => spendOf(b) - spendOf(a));
    // Food delivery and bakery items were the repeat causes in the interviews, so they win close calls.
    const weight = c.key === "food_delivery" || c.key === "bakery" ? 1.5 : 1;
    return { c, list, score: list.length >= 2 ? total(list) * weight : 0 };
  }).sort((a, b) => b.score - a.score)[0];
  if (!best?.score) return { suggestion: null, missing: "No category had repeat purchases last week, so there is nothing clear to cut." };
  const sum = total(best.list), n = best.list.length, skip = Math.max(1, Math.floor(n / 3));
  // Based on the smallest purchases, so the saving is never overstated.
  const save = total([...best.list].reverse().slice(0, skip));
  return { missing: "", suggestion: {
    ...newRow(uid, stableId(uid, "weekly", key)), kind: "weekly", key,
    title: `Skip ${skip === 1 ? "one" : skip} ${best.c.name.toLowerCase()} ${skip === 1 ? "purchase" : "purchases"} this week`,
    body: `You bought from ${best.c.name.toLowerCase()} ${n} times last week for ${fmt(sum)}. Skipping ${skip === 1 ? "even the smallest" : `the ${skip} smallest`} would keep ${fmt(save)} in your budget.`,
    tx_ids: best.list.map((t) => t.id), from_category_id: null, to_category_id: best.c.id, amount: save, status: "open",
  } };
}

/** Move spare budget to a category that is over, or on course to go over. The total never changes. */
export function reallocation(d: Data, uid: string, today: ISODate): Suggestion | null {
  const month = monthOf(today), day = +today.slice(8, 10), days = daysInMonth(month);
  if (day < 7) return null; // too early to judge pace
  const s = monthSummary(d, month);
  if (d.transactions.filter((t) => monthOf(t.date) === month && spendOf(t) > 0).length < 5) return null;
  const lines = s.lines.filter((l) => l.limit > 0 && !l.category.archived).map((l) => {
    const pace = l.category.is_everyday ? Math.round((Math.max(0, l.spent) / day) * (days - day)) : 0;
    return { ...l, end: l.spent + l.billsDue + pace };
  });
  const step = 50_00;
  for (const need of lines.filter((l) => l.end > l.limit).sort((a, b) => (b.end - b.limit) - (a.end - a.limit))) {
    const short = Math.ceil((need.end - need.limit) / step) * step;
    const donor = lines.filter((l) => l !== need && !l.category.is_planned && l.end < l.limit)
      .map((l) => ({ l, spare: Math.floor((l.limit - l.end) / step) * step })).sort((a, b) => b.spare - a.spare)[0];
    if (!donor || donor.spare < step) continue;
    const amount = Math.min(short, donor.spare);
    const key = `${month}:${donor.l.category.id}:${need.category.id}`;
    if (d.suggestions.some((x) => x.kind === "reallocation" && x.key === key && x.status !== "open")) continue;
    const txs = d.transactions.filter((t) => t.category_id === need.category.id && monthOf(t.date) === month && spendOf(t) > 0)
      .sort((a, b) => spendOf(b) - spendOf(a)).slice(0, 3);
    return {
      ...newRow(uid, stableId(uid, "realloc", key)), kind: "reallocation", key,
      title: `Move ${fmt(amount)} from ${donor.l.category.name} to ${need.category.name}`,
      body: `${need.category.name} ${need.left < 0 ? `is ${fmt(-need.left)} over budget` : `is on course to end about ${fmt(Math.ceil((need.end - need.limit) / 100) * 100)} over`}. ${donor.l.category.name} should have about ${fmt(Math.floor((donor.l.limit - donor.l.end) / 100) * 100)} spare. Your monthly total stays at ${fmt(s.limit)}.`,
      tx_ids: txs.map((t) => t.id), from_category_id: donor.l.category.id, to_category_id: need.category.id, amount, status: "open",
    };
  }
  return null;
}

export interface Advice { key: string; title: string; over: boolean; steps: string[]; purchases: Tx[] }
/** Ways to cut back, for each budget that has reached a warning level this month. The worst comes first. */
export function budgetAdvice(d: Data, today: ISODate): Advice[] {
  const month = monthOf(today), s = monthSummary(d, month), days = daysInMonth(month) - +today.slice(8) + 1;
  const time = days === 1 ? "today, the last day of the month" : `the last ${days} days of the month`;
  const perDay = (p: Paise) => Math.floor(p / days / 100) * 100;
  const bought = (id: string) => d.transactions.filter((t) => t.kind === "expense" && t.category_id === id && monthOf(t.date) === month && spendOf(t) > 0).sort((a, b) => spendOf(b) - spendOf(a));
  const flexible = s.lines.filter((l) => l.category.is_everyday && !l.category.is_planned && !l.category.archived);

  const each = s.lines.filter((l) => l.limit > 0 && l.spent * 100 >= l.limit * 70 && (l.left < 0 || !l.category.is_planned)).sort((a, b) => b.spent / b.limit - a.spent / a.limit).map((l): Advice => {
    const { name } = l.category, over = l.left < 0, steps: string[] = [], list = bought(l.category.id), health = l.category.key === "health", needed = l.category.key === "groceries" || l.category.key === "transport";
    if (health) steps.push("Do not put off care or medicine. Cut back somewhere else instead.");
    else if (!over) {
      if (l.safe <= 0) steps.push(`Nothing is spare in ${name}${l.billsDue ? ` once ${fmt(l.billsDue)} of bills are paid` : ""}. Hold off for ${time}.`);
      else if (perDay(l.safe) > 0) steps.push(days === 1 ? `Keep to ${fmt(l.safe)} ${time}.` : `Keep to about ${fmt(perDay(l.safe))} a day for ${time}.`);
    } else if (!l.category.is_planned) steps.push(needed ? `Pay only for what you need in ${name} for ${time}. Every new payment adds to the overspend.` : `Hold off on ${name} for ${time} if you can. Every new payment adds to the overspend.`);
    if (!l.category.is_planned && !health && list.length) {
      const shops = new Map<string, Tx[]>();
      for (const t of list) shops.set(t.merchant.toLowerCase(), [...(shops.get(t.merchant.toLowerCase()) ?? []), t]);
      const top = [...shops.values()].filter((x) => x.length > 1).sort((a, b) => total(b) - total(a))[0];
      // The smallest payment, so the saving is never overstated.
      if (top) steps.push(`Cut down on ${top[0].merchant} first: ${top.length} payments, ${fmt(total(top))} in all. Skipping one keeps at least ${fmt(spendOf(top.at(-1)!))}.`);
      else if (list[0]) steps.push(`The largest payment was ${fmt(spendOf(list[0]))} to ${list[0].merchant}. Put off anything similar until next month.`);
    }
    if (over) {
      const donor = flexible.filter((x) => x !== l && x.limit > 0 && x.safe >= 50_00 && x.spent * 100 < x.limit * 90).sort((a, b) => b.safe - a.safe)[0];
      if (donor) steps.push(donor.safe >= -l.left
        ? `To balance it, spend ${fmt(-l.left)} less on ${donor.category.name}, which still has ${fmt(donor.safe)}.`
        : `${donor.category.name} still has ${fmt(donor.safe)}. Leaving it unspent covers part of this.`);
      else steps.push("No other category has room to cover this. If it is a regular cost, plan a higher limit for next month.");
    }
    return { key: l.category.id, title: over ? `${name} is ${fmt(-l.left)} over` : `${name} has ${fmt(l.left)} left`, over, steps, purchases: list.slice(0, 3) };
  });

  if (s.limit <= 0 || s.spent * 100 < s.limit * 90) return each;
  const steps: string[] = [], over = s.left < 0;
  if (!over && perDay(s.safe) > 0) steps.push(days === 1 ? `Keep all spending to ${fmt(s.safe)} ${time}.` : `Keep all spending to about ${fmt(perDay(s.safe))} a day for ${time}.`);
  else steps.push(`Pay only for what you cannot put off for ${time}.`);
  const loose = s.lines.filter((l) => l.limit <= 0 && l.spent > 0).sort((a, b) => b.spent - a.spent);
  if (loose.length) steps.push(`${fmt(loose.reduce((n, l) => n + l.spent, 0))} went to categories with no limit: ${loose.slice(0, 3).map((l) => l.category.name).join(", ")}${loose.length > 3 ? ` and ${loose.length - 3} more` : ""}. Setting limits for them warns you earlier.`);
  const big = flexible.filter((l) => l.category.key !== "health").sort((a, b) => b.spent - a.spent)[0];
  if (big && big.spent > 0) steps.push(`${big.category.name} is your largest everyday cost at ${fmt(big.spent)}, so cutting there helps most.`);
  return [{ key: "month", title: over ? `Your whole budget is ${fmt(-s.left)} over` : `Your whole budget has ${fmt(s.left)} left`, over, steps, purchases: big ? bought(big.category.id).slice(0, 3) : [] }, ...each];
}
