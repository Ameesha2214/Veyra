/** All money is whole paise, always positive. Direction and kind say what it means. */
export type Paise = number;
export type ISODate = string; // YYYY-MM-DD
export type Month = string; // YYYY-MM

export interface Row { id: string; user_id: string; created_at: string }

export type Kind =
  | "expense" | "emi" | "card_bill" | "transfer" | "withdrawal"
  | "saving" | "refund" | "income";
export type Status = "settled" | "pending" | "failed";
export type Source = "manual" | "statement" | "email";
export type Method = "manual" | "statement" | "email";

export interface Settings extends Row {
  onboarded_at: string | null;
  methods: Method[];
  mute_all: boolean;
  snooze_until: string | null;
  browser_alerts: boolean;
  email_alerts: boolean;
  email_capture: boolean; // this and gmail_synced_at are kept for old data; mailboxes replaced them
  gmail_synced_at: string | null;
}
export interface Account extends Row {
  name: string;
  kind: "bank" | "card" | "wallet" | "cash";
  last4: string | null;
  balance: Paise | null;
  balance_on: ISODate | null;
}
/** One Gmail address the user allowed Veyra to read. */
export interface Mailbox extends Row {
  email: string;
  account_ids: string[]; // the accounts whose alerts arrive here, if the user said
  allowed_at: string | null; // when permission was given; null once it is withdrawn
  synced_at: string | null;
}
export interface Category extends Row {
  key: string | null; // set for built-in categories
  name: string;
  is_planned: boolean; // protected from suggestions
  is_everyday: boolean;
  muted: boolean;
  snooze_until: string | null;
  archived: boolean;
}
export interface Budget extends Row {
  month: Month;
  category_id: string;
  original_amount: Paise;
  current_amount: Paise;
}
export interface MonthPlan extends Row {
  month: Month;
  original_total: Paise;
  copied: boolean;
  confirmed_at: string | null; // user accepted or edited the plan
  complete_at: string | null; // user says every expense for the month is in
}
export interface Tx extends Row {
  account_id: string;
  date: ISODate;
  time: string | null;
  amount: Paise;
  currency: string;
  direction: "in" | "out";
  kind: Kind;
  status: Status;
  category_id: string | null;
  previous_category_id: string | null;
  merchant: string;
  note: string;
  source: Source;
  seen_in: Source[];
  source_keys: string[];
  ref: string | null;
  my_share: Paise | null;
  refund_of: string | null;
  pair_id: string | null;
  held: boolean; // not counted until the user confirms
  review: string | null; // why the user should look at it
}
export interface Match extends Row {
  transaction_id: string;
  candidate: Tx;
  reason: "amount" | "possible";
  status: "open" | "existing" | "incoming" | "both";
}
export interface ImportRec extends Row {
  account_id: string | null;
  source: "statement" | "email";
  file_name: string;
  period_start: ISODate;
  period_end: ISODate;
  rows_total: number;
  rows_added: number;
}
export interface Alert extends Row {
  month: Month;
  category_id: string | null; // null means the whole month
  threshold: 70 | 90 | 100;
  spent: Paise;
  limit_amount: Paise;
  data_as_of: ISODate;
  superseded: boolean; // a higher threshold was crossed by the same change
  read_at: string | null;
  acted_at: string | null;
  emailed_at: string | null;
  dismissed_at: string | null; // the user deleted it from the bell
}
export interface Bill extends Row {
  name: string;
  amount: Paise;
  due: ISODate;
  category_id: string | null;
  monthly: boolean;
  status: "upcoming" | "paid" | "cancelled";
  transaction_id: string | null;
  source: Source;
  source_key: string | null;
}
export interface Rule extends Row { pattern: string; category_id: string }
export interface CashCount extends Row { date: ISODate; amount: Paise }
export interface Suggestion extends Row {
  kind: "weekly" | "reallocation";
  key: string;
  title: string;
  body: string;
  tx_ids: string[];
  from_category_id: string | null;
  to_category_id: string | null;
  amount: Paise | null;
  status: "open" | "accepted" | "dismissed";
}

export interface Tables {
  settings: Settings;
  accounts: Account;
  mailboxes: Mailbox;
  categories: Category;
  budgets: Budget;
  month_plans: MonthPlan;
  transactions: Tx;
  matches: Match;
  imports: ImportRec;
  alerts: Alert;
  bills: Bill;
  rules: Rule;
  cash_counts: CashCount;
  suggestions: Suggestion;
}
export type TableName = keyof Tables;
export type Data = { [K in TableName]: Tables[K][] };
export type Op = {
  [K in TableName]:
    | { table: K; type: "upsert"; rows: Tables[K][] }
    | { table: K; type: "delete"; ids: string[] };
}[TableName];

/** Parents before children, so foreign keys always resolve. */
export const TABLES: TableName[] = [
  "settings", "accounts", "mailboxes", "categories", "budgets", "month_plans", "transactions",
  "matches", "imports", "alerts", "bills", "rules", "cash_counts", "suggestions",
];
export const emptyData = (): Data =>
  Object.fromEntries(TABLES.map((t) => [t, []])) as unknown as Data;
