import type { Account, Data, ISODate, Kind, Paise } from "./types";
import { byKey, findCategory } from "./classify";
import { addDays, addMonths, daysInMonth, isValidDate, monthOf, toInput } from "./util";

/** Turns spoken English into the same fields the user could have typed. Nothing here saves anything. */

// ---------- numbers ----------
const SMALL: Record<string, number> = Object.fromEntries([
  ..."zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ").map((w, i) => [w, i]),
  ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((w, i) => [w, (i + 2) * 10]),
]);
const SCALE: Record<string, number> = { hundred: 100, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7 };
const isNum = (t = "") => /^\d+(\.\d+)?$/.test(t);

/** "two hundred and fifty" -> "250", "1.5 lakh" -> "150000", "2k" -> "2000". Everything else is left alone. */
export function toDigits(text: string): string {
  const t = text.toLowerCase().replace(/\b(?:7|seven)[ -]eleven\b/g, "7-eleven").replace(/₹/g, " ₹ ").replace(/(\d),(?=\d)/g, "$1").replace(/([a-z])-(?=[a-z])/g, "$1 ")
    .replace(/[,.!?;:]+(?=\s|$)/g, "").replace(/\b(\d+(?:\.\d+)?)\s?k\b/g, (_, n) => String(+n * 1000)).trim().split(/\s+/);
  const out: string[] = [];
  for (let i = 0; i < t.length;) {
    let j = i, total = 0, cur: number | null = null, open = false; // open: more words may still add to cur
    for (; j < t.length; j++) {
      const w = t[j], next = t[j + 1];
      if (isNum(w)) { if (cur !== null) break; cur = +w; open = false; }
      else if (w in SMALL) {
        const v = SMALL[w];
        if (cur === null) { cur = v; open = true; }
        else if (!open) break;
        else if (cur > 0 && cur % 100 === 0) cur += v;
        else if (cur >= 20 && cur % 10 === 0 && v > 0 && v < 10) cur += v;
        else if (cur > 0 && cur < 100 && v >= 10) cur = cur * 100 + v; // "two fifty"
        else break;
      } else if (w in SCALE) {
        if (w === "hundred") { cur = (cur ?? 1) * 100; open = true; }
        else { total += (cur ?? 1) * SCALE[w]; cur = null; open = true; }
      } else if (w === "a" && next in SCALE && j === i) cur = 1;
      else if (w === "and" && j > i && open && t[j - 1] in SCALE && (next in SMALL || isNum(next))) continue;
      else if (w === "point" && cur !== null && (next in SMALL || isNum(next))) {
        let d = "";
        while (t[j + 1] in SMALL && SMALL[t[j + 1]] < 10 || /^\d$/.test(t[j + 1] ?? "")) { j++; d += SMALL[t[j]] ?? t[j]; }
        if (!d) break;
        cur = Number(`${cur}.${d}`); open = false;
      } else break;
    }
    if (j > i) { out.push(String(Number((total + (cur ?? 0)).toFixed(2)))); i = j; } else out.push(t[i++]);
  }
  return out.join(" ");
}

const CURRENCY: [RegExp, string][] = [[/^(?:dollars?|usd|\$)$/, "USD"], [/^(?:euros?|eur|€)$/, "EUR"], [/^(?:pounds?|gbp|£)$/, "GBP"], [/^(?:dirhams?|aed)$/, "AED"], [/^(?:rupees?|rs|inr|bucks|₹)$/, "INR"]];
const codeOf = (w: string) => CURRENCY.find(([re]) => re.test(w))?.[1] ?? "INR";
/** Marks every number said with a currency, so it cannot be confused with a date or a count. */
const markMoney = (s: string) => s
  .replace(/([$€£])\s*(?=\d)/g, "$1 ")
  .replace(/\b(\d+) rupees?(?: and)? (\d{1,2}) paise?\b/g, (_, r, p) => `INR:${r}.${p.padStart(2, "0")}`)
  .replace(/(?:₹|\brs\b\.?|\binr\b)\s*(\d+(?:\.\d+)?)(?:\s*(?:rupees?|rs)\b)?/g, "INR:$1")
  .replace(/([$€£])\s(\d+(?:\.\d+)?)/g, (_, c, n) => `${codeOf(c)}:${n}`)
  .replace(/(?<![:\d.])\b(\d+(?:\.\d+)?)\s*(rupees?|rs|inr|bucks|dollars?|usd|euros?|eur|pounds?|gbp|dirhams?|aed)\b/g, (_, n, c) => `${codeOf(c)}:${n}`);
const MONEY = /\b(INR|USD|EUR|GBP|AED):(\d+(?:\.\d+)?)/;
const LOOSE = /(?<![\w.:/%-])\d+(?:\.\d+)?(?![\w%/:-]|\.\d| ?(?:percent|per cent))/g;
const paise = (n: number): Paise | null => { const v = Math.round(n * 100); return v > 0 && v <= 1_000_000_000_00 ? v : null; };

function findMoney(s: string): { amount: Paise | null; currency: string; said: string; several: boolean } {
  const m = s.match(MONEY);
  if (m) return { amount: paise(+m[2]), currency: m[1], said: m[0], several: new Set(s.match(new RegExp(MONEY, "g"))).size > 1 };
  // Without the word "rupees", the largest number is the price: "2 coffees 120".
  const best = (s.match(LOOSE) ?? []).sort((a, b) => +b - +a)[0];
  return { amount: best ? paise(+best) : null, currency: "INR", said: best ?? "", several: false };
}

// ---------- dates ----------
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const ORD = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ");
const ORD_RE = `(?:(?:twenty|thirty)[ -])?(?:${ORD.join("|")}|thirtieth)`;
const ordNum = (s: string) => { const [a, b] = s.split(/[ -]/); const one = (w: string) => (w === "thirtieth" ? 30 : ORD.indexOf(w) + 1); return b ? SMALL[a] + one(b) : one(a); };
const ordinals = (s: string) => s.toLowerCase()
  .replace(new RegExp(`\\b(${ORD_RE})(?= (?:of )?(?:${MONTHS})\\b)`, "g"), (_, o) => `${ordNum(o)}th`)
  .replace(new RegExp(`\\b((?:${MONTHS}|on|due)(?: the)?) (${ORD_RE})\\b`, "g"), (_, m, o) => `${m} ${ordNum(o)}th`);
const monthNo = (s: string) => "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(s.slice(0, 3)) / 3 + 1;
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Finds a spoken date. "past" is for payments already made, "future" for bills still to come. */
export function findDate(s: string, today: ISODate, lean: "past" | "future"): { date: ISODate | null; said: string } {
  const past = lean === "past", hit = (re: RegExp, f: (m: RegExpMatchArray) => ISODate | null) => { const m = s.match(re); const date = m && f(m); return date && isValidDate(date) ? { date, said: m[0] } : null; };
  const inYear = (d: number, m: number, year?: string) => {
    if (year) return iso(+year < 100 ? 2000 + +year : +year, m, d);
    const y = +today.slice(0, 4), date = iso(y, m, d);
    return past && date > today ? iso(y - 1, m, d) : !past && date < today ? iso(y + 1, m, d) : date;
  };
  return hit(/\b(?:the )?day before yesterday\b/, () => addDays(today, -2))
    ?? hit(/\b(?:yesterday(?: (?:morning|afternoon|evening|night))?|last night)\b/, () => addDays(today, -1))
    ?? hit(/\b(?:the )?day after tomorrow\b/, () => addDays(today, 2))
    ?? hit(/\btomorrow\b/, () => addDays(today, 1))
    ?? hit(/\b(?:today|tonight|this (?:morning|afternoon|evening)|just now)\b/, () => today)
    ?? hit(/\b(\d{1,3}|a) (day|week)s? (?:ago|back)\b/, (m) => addDays(today, -(m[1] === "a" ? 1 : +m[1]) * (m[2] === "week" ? 7 : 1)))
    ?? hit(/\bin (\d{1,3}|a) (day|week)s?\b/, (m) => (past ? null : addDays(today, (m[1] === "a" ? 1 : +m[1]) * (m[2] === "week" ? 7 : 1))))
    ?? hit(/\b(?:on )?(\d{4})-(\d{2})-(\d{2})\b/, (m) => iso(+m[1], +m[2], +m[3]))
    ?? hit(/\b(?:on )?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?\b/, (m) => inYear(+m[1], +m[2], m[3]))
    ?? hit(new RegExp(`\\b(?:on )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTHS})\\b(?: (\\d{4})\\b)?`), (m) => inYear(+m[1], monthNo(m[2]), m[3]))
    ?? hit(new RegExp(`\\b(?:on )?(${MONTHS}) (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b(?: (\\d{4})\\b)?`), (m) => inYear(+m[2], monthNo(m[1]), m[3]))
    ?? hit(/\b(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)\b/, (m) => {
      const day = +m[1];
      if (day < 1 || day > 31) return null;
      for (let i = 0, mo = monthOf(today); i < 3; i++, mo = addMonths(mo, past ? -1 : 1)) {
        const date = iso(+mo.slice(0, 4), +mo.slice(5), day);
        if (day <= daysInMonth(mo) && (past ? date <= today : date >= today)) return date;
      }
      return null;
    })
    ?? hit(new RegExp(`\\b(?:(?:on|last|this|next|coming) )+(${DAYS.join("|")})\\b|\\b(${DAYS.join("|")})$`), (m) => {
      const want = DAYS.indexOf(m[1] ?? m[2]), now = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
      if (past) return addDays(today, -((now - want + 7) % 7 || (/last/.test(m[0]) ? 7 : 0)));
      return addDays(today, (want - now + 7) % 7 || (/next/.test(m[0]) ? 7 : 0));
    })
    ?? { date: null, said: "" };
}

// ---------- one box at a time ----------
export type VoiceKind = "text" | "amount" | "percent" | "digits" | "date" | "due" | "currency";
/** What to put in a box after the user speaks, or null when it does not fit that box. */
export function spokenValue(kind: VoiceKind, said: string, today: ISODate): string | null {
  const text = said.trim().replace(/[.?!]+$/, "");
  if (!text) return null;
  if (kind === "text") return text[0].toUpperCase() + text.slice(1);
  if (kind === "date" || kind === "due") return findDate(toDigits(ordinals(text)), today, kind === "due" ? "future" : "past").date;
  if (kind === "digits") {
    let twice = 1;
    return text.toLowerCase().split(/[\s-]+/).map((w) => {
      if (w === "double" || w === "triple") { twice = w === "double" ? 2 : 3; return ""; }
      const d = w === "oh" || w === "o" ? "0" : w in SMALL && SMALL[w] < 10 ? String(SMALL[w]) : w.replace(/\D/g, ""), r = d.repeat(twice);
      twice = 1; return r;
    }).join("") || null;
  }
  if (kind === "currency") { const w = text.toLowerCase().split(/\s+/).at(-1)!; return CURRENCY.find(([re]) => re.test(w))?.[1] ?? (/^[a-z]{3}$/i.test(text.replace(/[\s.]/g, "")) ? text.replace(/[\s.]/g, "").toUpperCase() : null); }
  if (kind === "percent") { const n = toDigits(text).match(/\d+(?:\.\d{1,2})?/)?.[0]; return n && +n <= 100 ? n : null; }
  const digits = markMoney(toDigits(text));
  if (/^(?:INR:)?0(?:\.0+)?$/.test(digits)) return "0";
  const { amount } = findMoney(digits);
  return amount === null ? null : toInput(amount);
}

// ---------- a whole record in one sentence ----------
export interface Spoken {
  amount: Paise | null; several: boolean; currency: string; kind: Kind; merchant: string; note: string;
  category_id: string | null; date: ISODate | null; account_id: string | null; to_account_id: string | null;
  share: { value: string; unit: "rupees" | "percent" } | null;
}
const HINTS: [RegExp, string][] = [
  [/\b(?:lunch|dinner|breakfast|brunch|tea|juice|ice cream|food|meal|eating out|ate)\b/, "eating_out"],
  [/\b(?:vegetables?|veggies|fruits?|rice|eggs?|bread|atta|provisions)\b/, "groceries"],
  [/\b(?:auto|cab|taxi|bus|train|flight|ticket to|rickshaw|toll|diesel)\b/, "transport"],
  [/\b(?:movies?|cinema|concert|games?|subscription)\b/, "entertainment"],
  [/\b(?:medicines?|doctor|dentist|tablets|gym|check ?up)\b/, "health"],
  [/\b(?:clothes|shoes|shirt|dress|jeans|gadget|headphones|phone cover)\b/, "shopping"],
  [/\b(?:electricity|internet|wifi|wi-fi|mobile|phone|water|gas|maintenance) (?:bill|recharge)\b/, "bills"],
];
const GENERIC = new Set(["bank", "account", "card", "credit", "debit", "savings", "saving", "current", "my", "the", "wallet", "cash", "salary", "limited", "ltd"]);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const caps = (s: string) => s.replace(/(^|[\s.&-])([a-z])/g, (m) => m.toUpperCase());
const FILLER = /^(?:i|we|i've|i'm|hey|hi|ok|okay|please|veyra|add|record|log|enter|save|note|an?|the|some|my|just|have|had|was|were|been|went|paid|pay|paying|spent|spend|gave|give|bought|buy|purchased|ordered|got|received|sent|made|took|withdrew|invested|expense|expenses|payment|amount|of|and|is|worth|refund|total|cost|costs|me|transferred|moved)\b\s*/;
const strip = (s: string) => { let t = s.trim(); for (let last = ""; t !== last;) { last = t; t = t.replace(FILLER, ""); } return t.replace(/\s+(?:of|and|is|was|the|for|to|at|on|from|in|by|with|worth)$/, "").trim(); };

type Known = Pick<Data, "accounts" | "categories" | "rules">;
export const parseEntry = (d: Known, said: string, today: ISODate): Spoken => parsePart(d, toDigits(ordinals(said)), today);
/** Reads one record from text whose numbers are already digits. */
function parsePart(d: Known, text: string, today: ISODate): Spoken {
  let s = ` ${text} `.replace(/\s+/g, " ");
  const cut = (x: string | RegExp) => { s = s.replace(x, " ").replace(/\s+/g, " "); };
  const when = findDate(s.trim(), today, "past");
  if (when.said) cut(new RegExp(`(?<![\\w])${esc(when.said)}(?![\\w])`));
  s = markMoney(s);

  // My share, before the amount: "1200 for dinner, my share is 400".
  let share: Spoken["share"] = null, ways = 0;
  const pct = s.match(/\bmy share (?:is |was |of )?(\d+(?:\.\d+)?) ?(?:%|percent|per cent)|\b(\d+(?:\.\d+)?) ?(?:%|percent|per cent) (?:of it |of that )?(?:is |was )?(?:mine|my share)\b/);
  const rs = pct ? null : s.match(/\bmy share (?:is |was |of )?(?:INR:)?(\d+(?:\.\d+)?)/);
  const n = s.match(/\bsplit (?:it )?(?:equally |evenly )?(?:(?:between|among|amongst|with|by) )?(\d{1,2})(?: ways| people| persons| friends| of us)?\b/);
  const half = s.match(/\b(?:split (?:it )?(?:in|into) half|half (?:of (?:it|that) )?(?:is|was) mine|my half)\b/);
  if (pct) { share = { value: pct[1] ?? pct[2], unit: "percent" }; cut(pct[0]); }
  else if (rs) { share = { value: toInput(Math.round(+rs[1] * 100)), unit: "rupees" }; cut(rs[0]); }
  else if (n && +n[1] > 1) { ways = +n[1]; cut(n[0]); }
  else if (half) { share = { value: "50", unit: "percent" }; cut(half[0]); }

  const money = findMoney(s);
  if (money.said) cut(new RegExp(`(?: (?:for|of|worth|is|was|around|about))? ${esc(money.said)}(?![\\w.])`));
  if (ways && money.amount) share = { value: toInput(Math.round(money.amount / ways)), unit: "rupees" };
  const whole = s;

  // Accounts, by the name the user gave them.
  const cash = d.accounts.find((a) => a.kind === "cash");
  const named: { a: Account; prep: string }[] = [];
  for (const a of d.accounts) {
    const key = a.kind === "cash" ? [] : a.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !GENERIC.has(w));
    if (!key.length) continue;
    const m = s.match(new RegExp(`\\b(?:(by|from|using|with|via|on|through|in|into|to) )?(?:my |the )?${key.join(" ")}(?: bank)?(?: (?:credit |debit )?card| account| wallet)?\\b`));
    // "paid HDFC" could be a payee, so an account needs a linking word.
    if (m?.[1]) { named.push({ a, prep: m[1] }); cut(m[0]); }
  }
  const into = named.find((x) => ["to", "into", "in"].includes(x.prep))?.a, from = named.find((x) => !["to", "into"].includes(x.prep))?.a;

  let kind: Kind = "expense";
  const has = (re: RegExp) => re.test(whole);
  const paid = has(/\b(?:paid|spent|gave|bought|ordered)\b/) && !has(/\bgot paid\b/);
  if (has(/\bcredit card (?:bill|payment|dues?)\b/)) kind = "card_bill";
  else if (has(/\bwithdr[ae]w|\bwithdrawal\b|\b(?:from|at) (?:the |an )?atm\b/)) kind = "withdrawal";
  else if (into && into.kind !== "card" && has(/\b(?:transferred|transfer|moved|deposited|deposit|sent)\b/)) kind = "transfer";
  else if (has(/\brefund(?:ed)?\b|\bmoney back\b/)) kind = "refund";
  else if (has(/\bemi\b|\bloan (?:payment|instal)/)) kind = "emi";
  else if (has(/\binvest(?:ed|ment)?\b|\bsip\b|\bmutual funds?\b|\bfixed deposit\b/)) kind = "saving";
  else if (!paid && has(/\b(?:received|credited|earned|salary|income|got paid|cashback)\b/)) kind = "income";

  let account: Account | undefined = kind === "transfer" ? from : kind === "income" || kind === "refund" ? into ?? from : from ?? into;
  if (/\bcash\b/.test(s)) {
    if (kind !== "withdrawal" && kind !== "income" && (kind !== "transfer" || !account)) account ??= cash;
    cut(/(?: (?:by|in|with|using|from|via))?(?: my)? cash(?: in hand)?\b/);
  }
  const cards = d.accounts.filter((a) => a.kind === "card");
  if (kind === "expense" && !account && cards.length === 1 && /\b(?:by|on|with|using|via) (?:my |the )?credit card\b/.test(s)) account = cards[0];
  if (kind === "card_bill" && account?.kind === "card") account = undefined;
  if (kind === "withdrawal" && account?.kind === "cash") account = undefined;
  cut(/ (?:by|on|with|using|via|through) (?:my |the )?(?:credit card|debit card|card|upi|gpay|google pay|phonepe|phone pe|bhim|net ?banking)\b/);

  // Who was paid, and what for.
  const stop = "(?=\\s+(?:for|on|to|at|by|using|with|from|via|in|and (?:paid|spent|bought|gave|ordered))\\s|\\s*$)";
  const who = s.match(new RegExp(`\\s(?:to|at|from|in)\\s+(.+?)${stop}`))?.[1], what = s.match(new RegExp(`\\s(?:for|on)\\s+(.+?)${stop}`))?.[1];
  const head = strip(s.split(/\s(?:to|at|from|in|for|on|by|with|using|via)\s/)[0]);
  const parts = [who, head, what].map((x) => strip(x ?? "")).filter(Boolean);
  let merchant = caps(parts[0] ?? "").slice(0, 80), note = parts.length > 1 ? caps(parts[1]).slice(0, 300) : "";
  if (kind === "withdrawal" || kind === "transfer") merchant = note = "";
  if (kind === "card_bill") { merchant = "Credit card bill"; note = ""; }

  const live = d.categories.filter((c) => !c.archived);
  const spoken = live.find((c) => [c.name, ...c.name.split("&")].some((p) => { const w = p.toLowerCase().replace("&", "and").trim(); return w.length > 3 && new RegExp(`\\b${esc(w)}\\b`).test(whole); }));
  const spend = kind === "expense";
  const category_id = kind === "emi" ? byKey(d, "emi") : !spend ? null
    : spoken?.id ?? findCategory(d, merchant) ?? findCategory(d, note) ?? byKey(d, HINTS.find(([re]) => re.test(whole))?.[1]);
  return {
    amount: money.amount, several: money.several, currency: money.currency, kind, merchant, note, category_id, date: when.date,
    account_id: account?.id ?? null, to_account_id: kind === "transfer" ? into!.id : null, share: spend ? share : null,
  };
}

// ---------- several records in one go ----------
const DOING = "paid|spent|gave|bought|ordered|received|got|transferred|moved|sent|withdrew|deposited|invested|earned";
const LINK = "on|for|at|to|from|in|by|with|using|via";
/** What is left of a part once its date and share are taken out, with money marked. */
function pricePart(part: string, today: ISODate): string {
  const when = findDate(part, today, "past").said;
  return markMoney(` ${when ? part.replace(when, " ") : part} `.replace(/\b(?:my share|split)\b.*$/, " ").replace(/\d+(?:\.\d+)? ?(?:%|percent|per cent)/g, " "));
}
function hasPrice(part: string, today: ISODate): boolean {
  const s = pricePart(part, today);
  if (MONEY.test(s)) return true;
  // "2 coffees" is a count, not a price.
  const counted = s.replace(new RegExp(`(?<![\\w.:])\\d{1,2} (?!(?:${LINK})\\b)(?=[a-z])`, "g"), " ");
  return findMoney(counted).amount !== null;
}
/** "250 on Swiggy 300 on Uber" or "milk 60 bread 40", said without a pause or an "and". */
function splitRun(part: string, today: ISODate): string[] {
  const when = findDate(part, today, "past").said;
  if (when && !part.startsWith(when) && !part.endsWith(when)) return [part];
  const priceFirst = new RegExp(`(?<![\\w.:])(?:(?:${DOING}) )?(?:₹ |rs )?\\d{2,}(?:\\.\\d+)?(?: rupees?| rs)? (?=(?:${LINK})\\b)`, "g");
  const starts = [...part.matchAll(priceFirst)].map((m) => m.index);
  const lead = starts.length ? part.slice(0, starts[0]).trim() : "";
  if (starts.length > 1 && !hasPrice(lead || "-", today) && (!lead || lead === when || lead.split(" ").length < 3))
    return starts.map((x, i) => part.slice(i ? x : 0, starts[i + 1]).trim());
  const priceLast = part.match(/[a-z][a-z' ]*? (?:₹ |rs )?\d{2,}(?:\.\d+)?(?: rupees?| rs)?(?= |$)/g);
  if (priceLast && priceLast.length > 1 && priceLast.join(" ") === part && !new RegExp(`\\b(?:${LINK})\\b`).test(part)) return priceLast;
  return [part];
}

/** Finds every record in what was said. "250 on Swiggy and 60 for milk in cash" gives two. */
export function parseEntries(d: Known, said: string, today: ISODate): Spoken[] {
  // A comma or full stop separates records, but not the digits of one number.
  const pieces = said.replace(/\b(rs)\./gi, "$1").split(/[,.;!?\n]+(?=\s|$)/).map((x) => toDigits(ordinals(x))).filter(Boolean)
    .flatMap((x) => x.split(/\s+(?:and then|and also|and|then|also|plus|after that)\s+/).map((text, i) => ({ text: text.replace(/^(?:and|then|also|plus|after that)\s+/, "").trim(), glue: i ? " and " : " " })))
    .filter((x) => x.text).flatMap((x) => splitRun(x.text, today).map((text, i) => (i ? { text, glue: " " } : { ...x, text })));

  const parts: string[] = [];
  let waiting = ""; // words that came before the price they belong to
  pieces.forEach((p, i) => {
    if (hasPrice(p.text, today)) { parts.push(waiting ? `${waiting}${p.glue}${p.text}` : p.text); waiting = ""; return; }
    const next = pieces.slice(i + 1).find((x) => hasPrice(x.text, today))?.text;
    const detail = new RegExp(`^(?:${LINK}|my|split|half|all|both|everything|it|was|worth|\\d+ ?%)\\b`).test(p.text) || findDate(p.text, today, "past").said === p.text;
    if (parts.length && (!next || detail || new RegExp(`^(?:i )?(?:(?:${DOING}) )?(?:₹ |rs )?\\d`).test(next))) parts[parts.length - 1] += `${p.glue}${p.text}`;
    else waiting = waiting ? `${waiting}${p.glue}${p.text}` : p.text;
  });
  if (parts.length < 2) return [parsePart(d, toDigits(ordinals(said)), today)];

  const ALL = /\b(?:all|both|everything)(?: of (?:them|it|these))?(?: (?:were|was|is|are|paid))?\b/;
  const last = parts.length - 1, shared = ALL.test(parts[last]);
  if (shared) parts[last] = parts[last].replace(ALL, " ").replace(/\s+/g, " ").trim();
  const out = parts.map((text, i) => {
    // "received 500 from Ravi and 300 from Asha": the second is also money received.
    const verb = parts.slice(0, i).reverse().map((x) => x.match(/\b(received|got|transferred|moved)\b/)?.[1] ?? (new RegExp(`\\b(?:${DOING})\\b`).test(x) ? "paid" : "")).find(Boolean);
    const same = verb && /^(?:₹ |rs )?\d/.test(text) && (/received|got/.test(verb) ? / from /.test(text) : verb !== "paid" && / to /.test(text));
    return parsePart(d, same ? `${verb} ${text}` : text, today);
  });

  // A date belongs to the record it is said with. Said before the first price, or with "both" or "all", it is meant for all of them.
  const first = findDate(parts[0], today, "past"), end = findDate(parts[last], today, "past");
  const price = parts[0].replace(first.said, (x) => "~".repeat(x.length)).search(/\d/);
  const opens = !!first.date && parts[0].indexOf(first.said) < price;
  const closes = shared && !!end.date && out.slice(0, last).every((x) => !x.date);
  let running = opens ? first.date : null;
  for (const x of out) { if (x.date && opens) running = x.date; x.date ??= running ?? (closes ? end.date : null); }
  if (shared && out[last].account_id && out[last].kind === "expense") for (const x of out) if (x.kind === "expense") x.account_id ??= out[last].account_id;
  return out;
}
