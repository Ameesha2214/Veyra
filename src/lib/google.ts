/** Talking to Google: which refusal is which, and staying inside Gmail's limits. */

/** An error from Google. `code` is safe to show: it only ever holds an HTTP status and Google's own reason names. */
export class GoogleError extends Error {
  constructor(message: string, readonly code: string, readonly reason: string, readonly fixUrl: string | null = null) { super(message); }
}
// Reason names only. Anything else in a reply, such as a message that might quote a request, is never shown.
const word = (x: unknown) => (typeof x === "string" && /^[A-Za-z][A-Za-z_]{1,59}$/.test(x) ? x : "");
const LIMIT = /^(rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED)$/;

interface Reply { error?: { status?: unknown; errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] } }
export function googleError(status: number, body: unknown, clientId = ""): GoogleError {
  const e = (body as Reply | null)?.error ?? {};
  const names = [...new Set([word(e.status), ...(Array.isArray(e.details) ? e.details : []).map((x) => word(x?.reason)), ...(Array.isArray(e.errors) ? e.errors : []).map((x) => word(x?.reason))].filter(Boolean))];
  const is = (...x: string[]) => names.some((n) => x.includes(n));
  const code = [`HTTP ${status}`, ...names].join(", ");
  const project = clientId.match(/^(\d+)-/)?.[1];
  const make = (message: string, reason: string, url: string | null = null) => new GoogleError(message, code, reason, url);
  if (is("SERVICE_DISABLED", "accessNotConfigured"))
    return make(`The Gmail API is not switched on in Veyra's Google Cloud project${project ? ` (project number ${project})` : ""}. The person running Veyra needs to enable it, wait a few minutes, then try again.`, "api_off",
      project ? `https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=${project}` : null);
  if (is("ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientPermissions")) return make("Google signed you in but did not give permission to read email. Connect again and allow it in Google's window.", "scope");
  if (is("domainPolicy")) return make("Your organisation does not let apps read this Gmail account. Ask its administrator, or use a personal Gmail address.", "policy");
  if (is("dailyLimitExceeded")) return make("Veyra has used up its Gmail allowance for today. Try again tomorrow.", "daily");
  if (status === 429 || names.some((n) => LIMIT.test(n))) return make("Gmail is limiting how fast emails can be read. Wait a minute, then try again.", "rate");
  if (status === 401) return make("Gmail access has expired. Connect again.", "expired");
  if (status === 403) return make("Google refused this request.", "refused");
  return make("Gmail did not respond as expected. Try again in a few minutes.", "other");
}
/** What went wrong in Google's own window, before Veyra was given any access. */
export function windowError(code: string | undefined): GoogleError {
  const c = word(code) || "unknown";
  if (c === "popup_failed_to_open") return new GoogleError("The browser blocked Google's window. Allow pop-ups for this site, then try again.", c, "popup");
  if (c === "popup_closed") return new GoogleError("The Google window was closed before access was given. If Google said \"Access blocked\", your address is not on Veyra's list of Google test users.", c, "closed");
  if (c === "access_denied") return new GoogleError("Gmail access was not given. Everything else still works.", c, "denied");
  return new GoogleError("Google could not give access.", c, "window");
}

export const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, fail) => {
  if (signal?.aborted) return fail(signal.reason);
  const stop = () => { clearTimeout(t); fail(signal!.reason); };
  const t = setTimeout(() => { signal?.removeEventListener("abort", stop); ok(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

/** Gmail allows each person 6,000 units a minute, and one full email costs 60. This stays a little below. */
export const UNITS = { profile: 1, list: 5, email: 60 }, PER_MINUTE = 5400;
export function pacer(now: () => number = Date.now, wait = pause) {
  let used: { at: number; units: number }[] = [];
  return async (units: number, signal?: AbortSignal) => {
    for (;;) {
      if (signal?.aborted) throw signal.reason;
      const t = now();
      used = used.filter((u) => t - u.at < 60_000);
      if (used.reduce((s, u) => s + u.units, 0) + units <= PER_MINUTE) { used.push({ at: t, units }); return; }
      await wait(Math.max(50, used[0].at + 60_000 - t), signal);
    }
  };
}
const paces = new Map<string, ReturnType<typeof pacer>>();

/** One request to Gmail. Speed limits are waited out; every other refusal is explained. */
export async function gmailGet(url: string, token: string, units: number, signal?: AbortSignal, wait = pause) {
  if (!paces.has(token)) paces.set(token, pacer(Date.now, wait));
  for (let attempt = 0; ; attempt++) {
    await paces.get(token)!(units, signal);
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
    if (r.ok) return r.json();
    const e = googleError(r.status, await r.json().catch(() => null), process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);
    if (e.reason !== "rate" || attempt >= 4) throw e;
    await wait([2, 8, 20, 35][attempt] * 1000, signal);
  }
}
