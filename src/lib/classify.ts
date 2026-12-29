import type { Data, Kind, Rule, Status } from "./types";
import { words } from "./engine";

export const DEFAULT_CATEGORIES: { key: string; name: string; planned?: boolean; everyday?: boolean }[] = [
  { key: "food_delivery", name: "Food delivery" },
  { key: "bakery", name: "Bakery & snacks" },
  { key: "groceries", name: "Groceries" },
  { key: "eating_out", name: "Eating out" },
  { key: "transport", name: "Transport" },
  { key: "shopping", name: "Shopping" },
  { key: "entertainment", name: "Entertainment" },
  { key: "health", name: "Health" },
  { key: "friends", name: "Friends & family" },
  { key: "rent", name: "Rent", planned: true, everyday: false },
  { key: "bills", name: "Bills & utilities", planned: true, everyday: false },
  { key: "emi", name: "EMIs & loans", planned: true, everyday: false },
];

const MERCHANTS: [RegExp, string][] = [
  [/swiggy\s*instamart|instamart|blinkit|zepto|bigbasket|big\s*bazaar|dmart|d-mart|avenue super|jiomart|reliance (fresh|smart)|grocer|kirana|supermarket|super\s*market|milk|dairy|kiranakart|blink commerce|innovative retail/i, "groceries"],
  [/swiggy|bundl tech|zomato|eatsure|faasos|box8|dominos|domino's|eatclub/i, "food_delivery"],
  [/baker|cake|iyengar|theobroma|sweets|snacks|monginis|patisserie/i, "bakery"],
  [/restaurant|cafe|coffee|starbucks|third wave|chaayos|chai|mcdonald|kfc|burger|pizza|biryani|hotel|dhaba|kitchen/i, "eating_out"],
  [/uber|\bola\b|olacabs|rapido|irctc|metro|bmtc|redbus|namma yatri|petrol|fuel|hpcl|bpcl|indian ?oil|iocl|shell|fastag|parking/i, "transport"],
  [/netflix|spotify|hotstar|prime video|bookmyshow|pvr|inox|youtube|sonyliv|steam/i, "entertainment"],
  [/apollo|pharm|medical|medplus|1mg|netmeds|hospital|clinic|practo|cult ?fit|cure ?fit|diagnostic/i, "health"],
  [/amazon|flipkart|myntra|ajio|nykaa|meesho|decathlon|ikea|croma|lifestyle|westside|zudio|trends|pantaloons/i, "shopping"],
  [/\brent\b|nobroker|nestaway/i, "rent"],
  [/airtel|\bjio\b|vodafone|\bvi\b|bsnl|bescom|electric|power|tneb|msedcl|adani|tata power|\bgas\b|indane|water board|broadband|act fibernet|recharge|insurance|\blic\b/i, "bills"],
];

export function findCategory(d: Pick<Data, "categories" | "rules">, text: string): string | null {
  const w = new Set(words(text));
  const rule = (d.rules as Rule[]).find((r) => { const p = words(r.pattern); return p.length > 0 && p.every((x) => w.has(x)); });
  if (rule && d.categories.some((c) => c.id === rule.category_id)) return rule.category_id;
  const key = MERCHANTS.find(([re]) => re.test(text))?.[1];
  return byKey(d, key);
}
export const byKey = (d: Pick<Data, "categories">, key?: string | null) =>
  (key && d.categories.find((c) => c.key === key && !c.archived)?.id) || null;

const title = (s: string) => s.toLowerCase().replace(/(^|[\s.&-])([a-z])/g, (m) => m.toUpperCase()).trim();

/** Pull a readable name out of a bank narration. */
export function merchantOf(narration: string): string {
  const n = narration.replace(/\s+/g, " ").trim();
  let m = n.match(/^(?:REV-?)?UPI-([^-@]+)/i) ?? n.match(/^(?:CRV )?(?:POS|ECOM(?: PUR)?) [\dX*]+ (.+?)(?: POS DEBIT)?$/i)
    ?? n.match(/^ACH [DC]-\s*([^-]+)/i) ?? n.match(/^(?:NEFT|RTGS) ?(?:CR|DR)?-[A-Z0-9]+-([^-]+)/i)
    ?? n.match(/^IMPS-\d+-([^-]+)/i) ?? n.match(/^(?:IB )?BILLPAY (?:DR)?-?([^-]+)/i);
  if (/^(ATW|NWD|EAW)-/i.test(n)) return "Cash withdrawal";
  return title(m?.[1] ?? n).slice(0, 80);
}

export interface Classified { kind: Kind; category_id: string | null; merchant: string; status: Status; held: boolean; review: string | null }

/** Simple rules only. Whatever they cannot place goes to the user, never to a silent guess. */
export function classifyNarration(d: Pick<Data, "categories" | "rules">, narration: string, dir: "in" | "out"): Classified {
  const merchant = merchantOf(narration);
  const base = { merchant, status: "settled" as const, held: false, review: null, category_id: null };
  const n = narration.toUpperCase();
  if (dir === "in") {
    if (/^REV|REVERSAL|REFUND|^CRV /.test(n)) return { ...base, kind: "refund", held: true, review: "refund" };
    if (/SALARY|INTEREST PAID|INT\.? ?PD|CASHBACK|DIVIDEND/.test(n)) return { ...base, kind: "income" };
    // Money back from a shop we know is probably a refund, but only the user can say.
    if (findCategory(d, merchant) && MERCHANTS.some(([re]) => re.test(merchant))) return { ...base, kind: "refund", held: true, review: "refund" };
    return { ...base, kind: "income" };
  }
  if (/^(ATW|NWD|EAW)[- ]|ATM W|CASH WDL|CASH WITHDRAWAL/.test(n)) return { ...base, kind: "withdrawal" };
  if (/CREDIT CARD|CC ?PAYMENT|CARD ?PAYMENT|\bCRED\b|CRED CLUB|BILLPAY DR-HDFC[A-Z0-9]*-?[\dX*]*\d{4}/.test(n)) return { ...base, kind: "card_bill", merchant: /^(IB )?BILLPAY/.test(n) ? "Credit card bill" : merchant };
  if (/\bEMI\b|LOAN|BAJAJ FIN|HOME CREDIT|KREDITBEE|HDB FIN/.test(n)) return { ...base, kind: "emi", category_id: byKey(d, "emi") };
  if (/ZERODHA|GROWW|\bSIP\b|MUTUAL FUND|INDIAN CLEARING CORP|\bNPS\b|\bPPF\b|\bFD (THROUGH|BOOK)|UPSTOX|KUVERA/.test(n)) return { ...base, kind: "saving" };
  // Rent is often only mentioned in the payment note, so look at the whole narration for that word.
  const category_id = findCategory(d, merchant) ?? (/\bRENT\b/.test(n) ? byKey(d, "rent") : null);
  return { ...base, kind: "expense", category_id, review: category_id ? null : "category" };
}
