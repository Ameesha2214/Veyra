import type { Account, Bill, Data, ISODate, Kind, Op, Paise, Status, Tx } from "./types";
import { GoogleError, UNITS, gmailGet } from "./google";
import { bankNamed } from "./accounts";
import { byKey, findCategory, merchantOf } from "./classify";
import { usualAccount } from "./engine";
import { plan, toOps } from "./reconcile";
import { addDays, applyOps, isValidDate, localDate, newRow, parseAmount, stableId } from "./util";

export interface Mail { id: string; from: string; subject: string; text: string; date: Date; mid?: string }
export interface MailResult {
  tx?: Tx;
  bill?: Bill;
  cancelled?: { name: string; amounts: Paise[] }; // a subscription that will not renew
  unknown?: { bank: string; last4: string; kind: "bank" | "card"; clear: boolean }; // a bank account Veyra has not been told about
  balance?: { account_id: string; balance: Paise; on: ISODate };
}

// Only Indian banks can hold a name ending in .bank.in, so any of those is a real bank.
const SENDERS: [domain: RegExp, bank: string][] = [
  [/^hdfc/, "HDFC Bank"], [/^icici/, "ICICI Bank"], [/^axis/, "Axis Bank"], [/^sbi\./, "State Bank of India"], [/^kotak/, "Kotak Mahindra Bank"], [/^idfc/, "IDFC FIRST Bank"],
  [/^yes/, "Yes Bank"], [/^indusind/, "IndusInd Bank"], [/^federal/, "Federal Bank"], [/^pnb/, "Punjab National Bank"], [/^canara/, "Canara Bank"], [/^bankofbaroda|^bob\./, "Bank of Baroda"],
  [/^union/, "Union Bank of India"], [/^indianbank/, "Indian Bank"], [/^aubank|^au\./, "AU Small Finance Bank"], [/^idbi/, "IDBI Bank"], [/^bankofindia|^boi\./, "Bank of India"],
];
const BANK = /@(?:[\w-]+\.)*((?:hdfcbank\.(?:net|com)|icicibank\.com|axisbank\.com|sbi\.co\.in|kotak\.com|idfcfirstbank\.com|yesbank\.in|indusind\.com|federalbank\.co\.in|pnb\.co\.in|canarabank\.com|bankofbaroda\.(?:com|in))|[\w-]+\.bank\.in)>?\s*$/i;
/** The bank an email came from: null when it is not a bank's address, "" when the bank's name is not known. */
function bankOf(from: string): string | null {
  const domain = from.trim().match(BANK)?.[1].toLowerCase();
  return domain === undefined ? null : SENDERS.find((x) => x[0].test(domain))?.[1] ?? "";
}
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const AMT = String.raw`(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)`;

export function findDate(s: string): ISODate | null {
  const a = s.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4}|\d{2})\b/);
  const b = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+(\d{4}|\d{2})\b/i);
  const c = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/i);
  const p = a ? [a[1], a[2], a[3]] : b ? [b[1], String(MON.indexOf(b[2].toLowerCase()) + 1), b[3]]
    : c ? [c[2], String(MON.indexOf(c[1].toLowerCase()) + 1), c[3]] : null;
  if (!p) return null;
  const iso = `${p[2].length === 2 ? "20" + p[2] : p[2]}-${p[1].padStart(2, "0")}-${p[0].padStart(2, "0")}`;
  return isValidDate(iso) ? iso : null;
}

/**
 * Who a UPI payment went to or came from. Banks word this in many ways, so it looks for the UPI ID itself
 * and the name beside it: "to VPA a@ybl SHOP on 12-12-26", "towards VPA a@ybl (SHOP)", "to SHOP (a@ybl)".
 */
export function payee(text: string, dirIn: boolean): { id: string; name: string } | null {
  // name@handle, but not an email address, which has a dot after the @.
  const all = [...text.matchAll(/([A-Za-z0-9][\w.-]*)@([A-Za-z][A-Za-z0-9]{1,20})(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g)];
  const lead = dirIn ? /(?:by|from)\s+(?:(?:VPA|UPI ID)[:\s]*)?(?:[^@]{2,50}\()?$/i : /(?:to|towards|at)\s+(?:(?:VPA|UPI ID)[:\s]*)?(?:[^@]{2,50}\()?$/i;
  const m = all.find((x) => lead.test(text.slice(Math.max(0, x.index - 70), x.index))) ?? (all.length === 1 ? all[0] : null);
  if (!m) return null;
  const after = text.slice(m.index + m[0].length), before = text.slice(Math.max(0, m.index - 70), m.index);
  const name = after.match(/^\s*\(([^()]{2,60})\)/)?.[1] ?? after.match(/^\s*[-,:]?\s*([A-Za-z][^@()]{1,60}?)\s+(?:on|dated)\s+\d/)?.[1]
    ?? before.match(/(?:to|towards|by|from)\s+([A-Z][\w&.*' -]{1,50}?)\s*\($/)?.[1] ?? "";
  return { id: m[0], name: name.replace(/^M\/S\.?\s*/i, "").trim() };
}
/** "Info: UPI/P2M/634612345002/SWIGGY" or "Info: SWIGGY", as some banks put it. */
function infoName(text: string): string | null {
  const s = text.match(/\b(?:info|merchant name)\s*:\s*([A-Za-z0-9][^.;:]{2,80})/i)?.[1];
  if (!s) return null;
  const parts = s.split("/").map((x) => x.trim());
  return (parts.length > 1 ? parts.find((x) => /[A-Za-z]{3}/.test(x) && !/^(UPI|P2M|P2A|P2P|IMPS|NEFT)$/i.test(x)) : s.replace(/\s+(?:on|the|if|available|avl)\b.*$/i, ""))?.slice(0, 60) ?? null;
}

/** Turns one email into at most one record. Only bank alerts count straight away; the rest wait for review. */
export function parseMail(d: Data, uid: string, mail: Mail, linked: string[] = []): MailResult {
  const text = `${mail.subject}\n${mail.text}`.replace(/\s+/g, " ").trim();
  const low = text.toLowerCase();
  const key = `gmail:${mail.id}`;
  const mailDay = localDate(mail.date);
  const bank = bankOf(mail.from), fromBank = bank !== null;
  // Codes and offers are never financial records.
  if (/\b(otp|one[- ]time password|verification code)\b/.test(low) && !/debited|credited/.test(low)) return {};

  const digits = text.match(/(?:a\/c|account|card)[^\d]{0,40}?(?:ending|xx|\*+|no\.?|number)?[^\d]{0,12}?(\d{4})\b/i)?.[1] ?? null;
  // A debit card's digits are not the account's digits, so they cannot say which account it is.
  const last4 = digits && new RegExp(`debit card[^\\d]{0,40}${digits}`, "i").test(text) ? null : digits;
  const isCard = /credit card/i.test(text);
  const kindHere = last4 ? (new RegExp(`card[^\\d]{0,40}${last4}`, "i").test(text) ? "card" : "bank") : isCard ? "card" : "bank";
  // Two banks can use the same last four digits, so an account named after another bank never matches.
  const named = (a: Account) => !!bank && bankNamed(a.name) === bank;
  const fits = d.accounts.filter((a) => a.kind !== "cash" && (!bank || !bankNamed(a.name) || named(a)));
  const best = (list: Account[]) => list.find((a) => named(a) && linked.includes(a.id)) ?? list.find(named) ?? list.find((a) => linked.includes(a.id)) ?? list[0] ?? null;
  const same = last4 ? fits.filter((a) => a.last4 === last4) : [];
  const open = fits.filter((a) => a.kind === kindHere && (!last4 || !a.last4));
  const account = best(same) ?? best(open);
  const sureOnes = open.filter((a) => named(a) || linked.includes(a.id));
  const known = same.length > 0 || (!last4 && sureOnes.length === 1);
  const bal = text.match(new RegExp(`(?:available|avl\\.?|current|closing)\\s*(?:bal(?:ance)?|limit)[^₹\\d]{0,40}?${AMT}`, "i"));
  const balance = fromBank && bal && same.length && account && !/limit/i.test(bal[0])
    ? { account_id: account.id, balance: parseAmount(bal[1]) ?? 0, on: mailDay } : undefined;

  const amounts = [...text.matchAll(new RegExp(AMT, "gi"))].map((m) => parseAmount(m[1])).filter((x): x is number => !!x);
  const fx = text.match(/\b(USD|EUR|GBP|AED|SGD)\s*([\d,]+(?:\.\d{1,2})?)/);
  const moved = /debited|credited|spent|paid|payment (?:of|received|successful)|transaction|txn|withdrawn|refund|purchase|order|charged/.test(low);

  // "Renews unless cancelled" is still a renewal, so only a cancellation that already happened counts.
  const service = "(?:subscription|membership|auto-?renewal|auto-?pay)", ended = "(?:cancelled|canceled|cancellation (?:is |has been )?confirmed)";
  if (!fromBank && new RegExp(`${service}.{0,60}${ended}|${ended}.{0,40}${service}`).test(low)
    && !/(unless|until|if|before|not|can be|may be|be) (?:it is |it's |you have |you've |been |yet )*cancell?ed/.test(low) && !/\bwill (?:be )?(?:auto-?)?renew|\brenews on/.test(low))
    return { balance, cancelled: { name: senderName(mail.from), amounts } };

  // A bill or renewal that has not been paid yet
  const dueAt = low.match(/(due (?:date|on|by)|pay(?:ment)? by|renews? on|will be (?:auto-?)?(?:debited|charged|renewed)|next billing date|upcoming)/);
  if (dueAt && amounts.length && !/has been debited|is debited|was debited|successfully paid|payment received/.test(low)) {
    const due = findDate(text.slice(dueAt.index! ));
    if (!due || due < addDays(mailDay, -1)) return { balance };
    const name = senderName(mail.from);
    const total = text.match(new RegExp(`(?:total amount due|amount due|bill amount|amount payable)[^₹\\d]{0,30}?${AMT}`, "i"));
    return { balance, bill: {
      ...newRow(uid, stableId(uid, key)), name, amount: (total && parseAmount(total[1])) || amounts[0], due,
      category_id: isCard ? null : findCategory(d, `${name} ${mail.subject}`) ?? byKey(d, "bills"),
      monthly: /renew|subscription|monthly/.test(low), status: "upcoming", transaction_id: null, source: "email", source_key: key,
    } };
  }
  if (!moved || (!amounts.length && !fx)) return { balance };

  const has = (re: RegExp) => re.test(low);
  // "To be credited" or "initiated" means the money has not moved yet.
  const status: Status = has(/declined|failed|unsuccessful|could not be processed|cancelled|canceled/) ? "failed"
    : has(/refund.{0,60}(initiated|will be|within|processed in)|\bpending\b|in process/) ? "pending" : "settled";
  // The card's own bank confirming that a bill payment arrived: neither income nor spending.
  const cardPaid = fromBank && isCard && has(/payment/) && has(/received|credited/) && !has(/refund|reversal|cashback|debited|spent/);
  const dirIn = !cardPaid && has(/refund/) || (has(/credited|received|cashback/) && !has(/debited/) && !has(/payment received/));
  let kind: Kind = "expense";
  if (cardPaid) kind = "card_bill";
  else if (dirIn) kind = has(/refund|reversal/) ? "refund" : "income";
  else if (has(/withdrawn|atm withdrawal|cash withdrawal/)) kind = "withdrawal";
  else if (has(/credit card (bill )?payment|payment.{0,40}towards your.{0,30}credit card/) || (isCard && has(/payment (of|received)/))) kind = "card_bill";
  else if (has(/\bemi\b|\bloan\b/)) kind = "emi";
  else if (has(/\bsip\b|mutual fund/)) kind = "saving";
  // Points are not money.
  if (has(/reward points/) && !has(/debited|credited|spent/)) return { balance };

  const upi = payee(text, dirIn), info = upi ? null : infoName(text);
  const at = text.match(/(?:\bat\b|towards|\bto\b)\s+([A-Z0-9][\w&.*' -]{2,40}?)\s+(?:on|via|using|from|has|is|was|for|ref)\b/);
  const merchant = kind === "withdrawal" ? "Cash withdrawal" : upi && !upi.name ? upi.id : merchantOf(upi?.name || info || at?.[1] || senderName(mail.from));
  const ref = text.match(/(?:reference|ref|rrn|utr|txn|transaction)\s*(?:no|number|id)?\.?\s*(?:is|:)?\s*#?([A-Z]*\d{6,}[A-Z0-9]*)/i)?.[1] ?? null;
  const items = [...mail.text.matchAll(/\b(\d{1,2})\s*x\s+([A-Za-z][A-Za-z ()-]{2,40})/g)].slice(0, 10).map((m) => `${m[1]} × ${m[2].trim()}`);
  const time = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?\b/);
  const total = text.match(new RegExp(`(?:grand total|order total|total paid|amount paid|total)[^₹\\d]{0,20}?${AMT}`, "i"));
  const inr = (fromBank ? amounts[0] : total && parseAmount(total[1])) || amounts[0];
  const amount = inr ?? parseAmount(fx![2]);
  if (!amount) return { balance };
  const category_id = kind === "emi" ? byKey(d, "emi") : kind === "expense" ? findCategory(d, merchant) ?? (upi ? findCategory(d, upi.id.split("@")[0].replace(/[._-]/g, " ")) : null) : null;
  // Unsure means: not a bank, or a bank alert we could not fully read.
  const vague = kind === "expense" && !upi && !info && !at;
  const unsure = !fromBank || !known || vague;
  const held = status === "settled" && (unsure || kind === "refund");
  const unknown = bank && last4 && !known ? { bank, last4, kind: kindHere as "bank" | "card", clear: !vague && status === "settled" } : undefined;
  return { balance, unknown, tx: {
    ...newRow(uid, stableId(uid, key)),
    account_id: account?.id ?? (linked.find((id) => d.accounts.some((a) => a.id === id)) ?? usualAccount(d)),
    date: (fromBank && findDate(text)) || mailDay, time: time ? `${time[1].padStart(2, "0")}:${time[2]}` : null,
    amount, currency: inr ? "INR" : fx![1], direction: dirIn || (cardPaid && account?.kind === "card") ? "in" : "out", kind, status, category_id, previous_category_id: null,
    merchant, note: items.join(", "), source: "email", seen_in: ["email"], source_keys: [key, ...(mail.mid ? [`msg:${mail.mid}`] : [])], ref, my_share: null, refund_of: null, pair_id: null,
    held, review: status !== "settled" ? null : kind === "refund" ? "refund" : unsure ? "email" : kind === "expense" && !category_id ? "category" : null,
  } };
}
/** Bank alerts first, so a shop's receipt for the same payment joins the bank's record. */
export interface NewAccount { bank: string; last4: string; kind: "bank" | "card"; tx_ids: string[]; clear: string[] }
export function ingestMails(start: Data, uid: string, mails: Mail[], linked: string[] = []): { ops: Op[]; found: number; unknown: NewAccount[] } {
  const rank = (m: Mail) => (bankOf(m.from) !== null ? 0 : 1);
  let d = start, found = 0;
  const ops: Op[] = [], unknown = new Map<string, NewAccount>();
  for (const m of [...mails].sort((a, b) => rank(a) - rank(b) || +a.date - +b.date)) {
    const r = parseMail(d, uid, m, linked);
    const now: Op[] = [];
    if (r.tx) now.push(...toOps(d, plan(d, [r.tx])));
    if (r.bill && !d.bills.some((b) => b.source_key === r.bill!.source_key || (b.name === r.bill!.name && b.due === r.bill!.due))) now.push({ table: "bills", type: "upsert", rows: [r.bill] });
    if (r.cancelled) {
      // Only bills that came from email, and only when it is clear which one is meant.
      const mine = d.bills.filter((b) => b.status === "upcoming" && b.source === "email" && b.name === r.cancelled!.name);
      const exact = mine.filter((b) => r.cancelled!.amounts.includes(b.amount));
      const one = mine.length === 1 ? mine : exact.length === 1 ? exact : [];
      if (one.length) now.push({ table: "bills", type: "upsert", rows: [{ ...one[0], status: "cancelled" }] });
    }
    if (r.tx && r.unknown && now.length) addUnknown(unknown, r.unknown, r.tx.id);
    if (now.length) found++;
    const acc = r.balance && d.accounts.find((a) => a.id === r.balance!.account_id);
    if (acc && (!acc.balance_on || acc.balance_on <= r.balance!.on)) now.push({ table: "accounts", type: "upsert", rows: [{ ...acc, balance: r.balance!.balance, balance_on: r.balance!.on }] });
    d = applyOps(d, now);
    ops.push(...now);
  }
  return { ops, found, unknown: [...unknown.values()] };
}

/** Goes up when Veyra learns to read emails better, so waiting payments are looked at once more. */
export const READER = 2;
const canImprove = (d: Data, t: Tx) => t.source === "email" && !t.category_id && !t.pair_id && t.status === "settled"
  && ((t.held && t.review === "email") || (!t.held && t.kind === "income" && /\bbank|bank\b|instaalert/i.test(t.merchant)))
  && !d.matches.some((m) => m.transaction_id === t.id);
/** The Gmail ids of emails behind payments that are still unclear. */
export const waitingIds = (d: Data) => d.transactions.filter((t) => canImprove(d, t)).flatMap((t) => t.source_keys.filter((k) => k.startsWith("gmail:")).slice(0, 1).map((k) => k.slice(6)));

/** Reads those emails again. Only payments the user has not answered yet change; nothing deleted comes back. */
export function rereadMails(start: Data, uid: string, mails: Mail[], linked: string[] = []): { ops: Op[]; fixed: number; unknown: NewAccount[] } {
  let d = start, fixed = 0;
  const ops: Op[] = [], unknown = new Map<string, NewAccount>();
  for (const m of mails) {
    const old = d.transactions.find((t) => t.source_keys.includes(`gmail:${m.id}`));
    if (!old || !canImprove(d, old)) continue;
    const rest = applyOps(d, [{ table: "transactions", type: "delete", ids: [old.id] }]);
    const r = parseMail(rest, uid, m, linked);
    if (!r.tx) continue;
    let now: Op[] = [];
    if (!old.held) { if (r.tx.merchant !== old.merchant) now = [{ table: "transactions", type: "upsert", rows: [{ ...old, merchant: r.tx.merchant }] }]; }
    else {
      const fresh: Tx = { ...r.tx, id: old.id, created_at: old.created_at, note: old.note || r.tx.note };
      const [p] = plan(rest, [fresh]);
      if (p.verdict === "duplicate") continue;
      if (fresh.merchant === old.merchant && fresh.held && !r.unknown) continue;
      // Now that the shop is known, it may turn out to be a payment Veyra already has.
      now = [...toOps(rest, [p]), ...(p.verdict === "new" ? [] : [{ table: "transactions", type: "delete", ids: [old.id] } as Op])];
      if (r.unknown && p.verdict === "new") addUnknown(unknown, r.unknown, old.id);
    }
    if (now.length && r.tx.merchant !== old.merchant) fixed++;
    d = applyOps(d, now); ops.push(...now);
  }
  return { ops, fixed, unknown: [...unknown.values()] };
}
function addUnknown(all: Map<string, NewAccount>, x: NonNullable<MailResult["unknown"]>, id: string) {
  const k = `${x.bank} ${x.last4}`, u = all.get(k) ?? { bank: x.bank, last4: x.last4, kind: x.kind, tx_ids: [], clear: [] };
  u.tx_ids.push(id); if (x.clear) u.clear.push(id);
  all.set(k, u);
}

/** The user says an account seen in bank emails is theirs: a new one, or one they already added without its digits. */
export function claimAccount(d: Data, uid: string, u: NewAccount, existing: Account | null): Op[] {
  const account: Account = existing ? { ...existing, last4: u.last4 }
    : { ...newRow(uid, stableId(uid, "account", u.bank, u.last4)), name: u.bank, kind: u.kind, last4: u.last4, balance: null, balance_on: null };
  const rows = d.transactions.filter((t) => u.tx_ids.includes(t.id) && t.held).map((t): Tx => {
    // What was only unclear because of the account now counts. Refunds and unreadable alerts still wait for the user.
    const free = u.clear.includes(t.id) && t.review === "email";
    return { ...t, account_id: account.id, ...(free ? { held: false, review: t.kind === "expense" && !t.category_id ? "category" : null } : {}) };
  });
  const next = applyOps(d, [{ table: "accounts", type: "upsert", rows: [account] }]);
  return [{ table: "accounts", type: "upsert", rows: [account] }, ...toOps(next, rows.map((tx) => ({ tx, verdict: "new" as const, existing: null })))];
}
const senderName = (from: string) => (from.match(/^"?([^"<]+?)"?\s*</)?.[1] ?? from.match(/@([\w-]+)/)?.[1] ?? from).slice(0, 60);

// ---------- Gmail, read directly by the browser ----------
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const API = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const QUERY = '(debited OR credited OR "amount due" OR "due date" OR receipt OR refund OR renews OR "payment of" OR "order total" OR withdrawn OR declined OR EMI) -in:chats -category:social';

interface Part { mimeType?: string; body?: { data?: string }; parts?: Part[] }
export function decodeBody(p: Part): string {
  const find = (x: Part, type: string): string | null =>
    x.mimeType === type && x.body?.data ? x.body.data : x.parts?.map((c) => find(c, type)).find(Boolean) ?? null;
  const dec = (b: string) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
  const html = find(p, "text/html"), plain = find(p, "text/plain");
  if (plain) return dec(plain);
  return html ? dec(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ").replace(/&#8377;|&#x20b9;/gi, "₹").replace(/&amp;/g, "&").replace(/&[a-z]+;/g, " ") : "";
}

/** Which address the user picked in Google's window. */
export async function gmailAddress(token: string): Promise<string> {
  const r = await gmailGet("https://gmail.googleapis.com/gmail/v1/users/me/profile", token, UNITS.profile);
  return String(r.emailAddress).toLowerCase();
}

export async function fetchMails(token: string, since: ISODate, signal: AbortSignal, onProgress: (done: number, total: number) => void): Promise<{ mails: Mail[]; truncated: boolean }> {
  const get = (url: string, units: number) => gmailGet(url, token, units, signal);
  const ids: string[] = [];
  let page: string | undefined;
  do {
    const q = new URLSearchParams({ q: `${QUERY} after:${since.replace(/-/g, "/")}`, maxResults: "100", ...(page ? { pageToken: page } : {}) });
    const r = await get(`${API}?${q}`, UNITS.list);
    ids.push(...(r.messages ?? []).map((m: { id: string }) => m.id));
    page = r.nextPageToken;
  } while (page && ids.length < 500);
  return { mails: await fetchByIds(token, ids, signal, onProgress), truncated: !!page };
}
/** Whole emails by their Gmail id. Ones that are gone, or belong to another address, are left out. */
export async function fetchByIds(token: string, ids: string[], signal: AbortSignal, onProgress: (done: number, total: number) => void): Promise<Mail[]> {
  const mails: Mail[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const some = await Promise.all(ids.slice(i, i + 10).map(async (id): Promise<Mail | null> => {
      const m = await gmailGet(`${API}/${encodeURIComponent(id)}?format=full`, token, UNITS.email, signal).catch((e) => { if (e instanceof GoogleError && e.code.startsWith("HTTP 404")) return null; throw e; });
      if (!m) return null;
      const h = (n: string) => m.payload.headers.find((x: { name: string; value: string }) => x.name.toLowerCase() === n)?.value ?? "";
      return { id, from: h("from"), subject: h("subject"), text: decodeBody(m.payload), mid: h("message-id") || undefined, date: new Date(Number(m.internalDate)) };
    }));
    mails.push(...some.filter((m): m is Mail => !!m));
    onProgress(Math.min(i + 10, ids.length), ids.length);
  }
  return mails;
}
