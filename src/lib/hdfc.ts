import type { ISODate, Paise } from "./types";
import { isValidDate, parseAmount } from "./util";

/** One piece of text on a PDF page. y grows downwards. */
export interface Item { s: string; x: number; y: number; w: number }
export interface StatementRow {
  line: number;
  date: ISODate;
  narration: string;
  ref: string | null;
  amount: Paise;
  dir: "in" | "out";
  balance: Paise;
  problem: string | null;
}
export interface Statement {
  account_last4: string | null;
  holder: string; // name printed on the statement, used only to spot transfers to the same person
  from: ISODate;
  to: ISODate;
  rows: StatementRow[];
  broken: string[]; // lines that start like a transaction but could not be read
  warnings: string[];
}
export class StatementError extends Error {}

const DATE = String.raw`\d{2}/\d{2}/\d{2,4}`;
const MONEY = String.raw`-?\d[\d,]*\.\d{2}`;
const ROW = new RegExp(`^(${DATE})\\s+(.*?)\\s*(${DATE})\\s+(${MONEY})(?:\\s+(${MONEY}))?\\s+(${MONEY})$`);

function toISO(d: string): ISODate | null {
  const [dd, mm, yy] = d.split("/");
  const iso = `${yy.length === 2 ? "20" + yy : yy}-${mm}-${dd}`;
  return isValidDate(iso) ? iso : null;
}
const money = (s: string): Paise => {
  const neg = s.startsWith("-");
  const v = /^-?0+\.00$/.test(s) ? 0 : parseAmount(s.replace("-", "")) ?? NaN;
  return neg ? -v : v;
};

interface Open { row: StatementRow; page: number; y: number; col: "in" | "out" | null }
interface Line { text: string; items: Item[]; page: number }
function toLines(pages: Item[][]): Line[] {
  return pages.flatMap((items, page) => {
    const rows: Item[][] = [];
    for (const it of [...items].filter((i) => i.s.trim()).sort((a, b) => a.y - b.y)) {
      const last = rows.at(-1);
      if (last && Math.abs(last[0].y - it.y) <= 3) last.push(it);
      else rows.push([it]);
    }
    return rows.map((r) => {
      r.sort((a, b) => a.x - b.x);
      return { items: r, page, text: r.map((i) => i.s.trim()).join(" ").replace(/\s+/g, " ") };
    });
  });
}

/** Reads an HDFC Bank savings or current account statement. Every amount is checked against the running balance. */
export function parseHdfc(pages: Item[][]): Statement {
  const lines = toLines(pages);
  const all = lines.map((l) => l.text).join("\n");
  if (!all.trim()) throw new StatementError("This PDF has no readable text. It may be a scan. Download the statement from HDFC NetBanking and try again.");
  if (/minimum amount due|credit card statement/i.test(all))
    throw new StatementError("This looks like a credit card statement. Veyra reads HDFC bank account statements for now. You can add card purchases by hand.");
  if (!/hdfc\s*bank/i.test(all)) throw new StatementError("This does not look like an HDFC Bank statement. Veyra only reads HDFC PDFs for now. You can add expenses from other banks by hand.");

  const period = all.match(new RegExp(`from\\s*:?\\s*(${DATE})\\s*to\\s*:?\\s*(${DATE})`, "i"));
  const acct = all.match(/account\s*(?:no|number)\.?\s*:?\s*([\dX*]{4,})/i)?.[1].slice(-4) ?? null;
  const sumIdx = lines.findIndex((l) => /statement summary/i.test(l.text));
  let summary: { opening: Paise; debits: Paise; credits: Paise; closing: Paise; count: number } | null = null;
  if (sumIdx >= 0)
    for (const l of lines.slice(sumIdx, sumIdx + 6)) {
      const m = l.text.match(new RegExp(`^(${MONEY})\\s+(\\d+)\\s+(\\d+)\\s+(${MONEY})\\s+(${MONEY})\\s+(${MONEY})$`));
      if (m) { summary = { opening: money(m[1]), count: +m[2] + +m[3], debits: money(m[4]), credits: money(m[5]), closing: money(m[6]) }; break; }
    }

  const header = lines.slice(0, Math.max(0, lines.findIndex((l) => /withdrawal/i.test(l.text) && /deposit/i.test(l.text))));
  const holder = header.flatMap((l) => l.items).map((i) => i.s.trim().match(/^(?:MR|MRS|MS|MISS|DR)\.?\s+([A-Z][A-Z .]{2,60})$/i)?.[1]).find(Boolean) ?? "";

  let outRight: number | null = null, inRight: number | null = null, narrX: number | null = null;
  let current = null as Open | null;
  const parsed: Open[] = [];
  const broken: string[] = [];

  for (const l of sumIdx >= 0 ? lines.slice(0, sumIdx) : lines) {
    if (/withdrawal/i.test(l.text) && /deposit/i.test(l.text)) {
      const right = (re: RegExp) => { const i = l.items.find((x) => re.test(x.s)); return i ? i.x + i.w : null; };
      outRight = right(/withdrawal/i); inRight = right(/deposit/i);
      narrX = l.items.find((x) => /narration/i.test(x.s))?.x ?? null;
      current = null;
      continue;
    }
    const m = l.text.match(ROW);
    if (m) {
      const date = toISO(m[1]);
      // Some exports print 0.00 in the empty column, giving three amounts.
      const a = money(m[4]), b = m[5] ? money(m[5]) : null;
      const amount = b === null ? a : a || b;
      let col: "in" | "out" | null = b === null ? null : a ? "out" : "in";
      if (b === null && outRight !== null && inRight !== null) {
        const it = l.items.filter((i) => i.s.trim() === m[4]).at(-1);
        if (it) { const r = it.x + it.w; col = Math.abs(r - outRight) <= Math.abs(r - inRight) ? "out" : "in"; }
      }
      const parts = m[2].split(" ");
      const ref = parts.length > 1 && /^[A-Z0-9]{8,}$/i.test(parts.at(-1)!) && /\d{4}/.test(parts.at(-1)!) ? parts.pop()! : null;
      if (!date || !amount || amount < 0 || Number.isNaN(amount)) { broken.push(l.text); current = null; continue; }
      current = {
        page: l.page, y: l.items[0].y, col,
        row: { line: parsed.length + 1, date, narration: parts.join(" "), ref, amount, dir: col ?? "out", balance: money(m[6]), problem: null },
      };
      parsed.push(current);
    } else if (new RegExp(`^${DATE}(\\s|$)`).test(l.text)) {
      broken.push(l.text); current = null;
    } else if (current && l.page === current.page && l.items[0].y - current.y < 16
      && (narrX === null || Math.abs(l.items[0].x - narrX) < 40) && !/hdfc bank limited|closing balance includes|page no/i.test(l.text)) {
      // Long narrations wrap onto the next line, often in the middle of a word.
      current.row.narration += (/^(UPI|ACH|NEFT|IMPS)/i.test(current.row.narration) ? "" : " ") + l.text;
      current.y = l.items[0].y;
    } else current = null;
  }
  if (!parsed.length) throw new StatementError(broken.length
    ? "The transactions in this statement could not be read. Nothing was imported."
    : "This statement has no transactions in it.");

  let prev: Paise | null = summary?.opening ?? null;
  for (const p of parsed) {
    const { row } = p;
    if (prev !== null) {
      const diff = row.balance - prev;
      if (Math.abs(diff) === row.amount) row.dir = diff > 0 ? "in" : "out";
      else row.problem = "The amount does not match the change in balance. Check it against your statement.";
    } else if (!p.col) row.problem = "Could not tell whether this was money in or out.";
    prev = row.balance;
  }

  const rows = parsed.map((p) => p.row);
  const warnings: string[] = [];
  if (broken.length) warnings.push(`${broken.length} ${broken.length === 1 ? "line" : "lines"} could not be read. They are listed below and will not be imported.`);
  if (summary) {
    const total = (d: "in" | "out") => rows.filter((r) => r.dir === d).reduce((s, r) => s + r.amount, 0);
    if (rows.length !== summary.count || total("out") !== summary.debits || total("in") !== summary.credits)
      warnings.push("The rows found do not add up to the totals printed on the statement. Some transactions may be missing.");
  } else warnings.push("This file has no summary at the end, so it may be incomplete. Check that every transaction is here.");

  const dates = rows.map((r) => r.date).sort();
  return {
    account_last4: acct, holder: holder.replace(/\s+/g, " ").trim(), rows, broken, warnings,
    from: (period && toISO(period[1])) || dates[0],
    to: (period && toISO(period[2])) || dates.at(-1)!,
  };
}
