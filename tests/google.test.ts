import { afterEach, describe, expect, it, vi } from "vitest";
import { GMAIL_SCOPE, fetchMails, gmailAddress } from "@/lib/gmail";
import { PER_MINUTE, gmailGet, googleError, pacer, windowError } from "@/lib/google";

const ID = "129315888966-abc.apps.googleusercontent.com", TOKEN = "ya29.secret-token-value";
const old = (reason: string, code = 403) => ({ error: { code, message: `Request had token ${TOKEN}`, errors: [{ domain: "x", reason, message: TOKEN }] } });
const disabled = { error: { code: 403, status: "PERMISSION_DENIED", message: "Gmail API has not been used in project 1 before", errors: [{ reason: "accessNotConfigured" }], details: [{ "@type": "ErrorInfo", reason: "SERVICE_DISABLED", metadata: { activationUrl: "https://evil.example" } }] } };
afterEach(() => vi.unstubAllGlobals());

describe("Google's refusals", () => {
  it("names a switched-off Gmail API, with the project and a safe link", () => {
    const e = googleError(403, disabled, ID);
    expect(e.message).toMatch(/Gmail API is not switched on.*129315888966/);
    expect(e.code).toBe("HTTP 403, PERMISSION_DENIED, SERVICE_DISABLED, accessNotConfigured");
    expect(e.fixUrl).toBe("https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=129315888966");
  });
  it.each([
    [403, old("insufficientPermissions"), "scope"], [403, { error: { status: "PERMISSION_DENIED", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } }, "scope"], [403, old("domainPolicy"), "policy"],
    [403, old("dailyLimitExceeded"), "daily"], [403, old("userRateLimitExceeded"), "rate"], [403, old("rateLimitExceeded"), "rate"], [429, null, "rate"],
    [401, old("authError", 401), "expired"], [403, old("somethingNew"), "refused"], [403, null, "refused"], [500, "oops", "other"], [400, { error: { errors: "bad", details: 5 } }, "other"],
  ])("%i %j is %s", (status, body, reason) => expect(googleError(status, body, ID).reason).toBe(reason));
  it("never shows a token, whatever the reply holds", () => {
    for (const b of [old("x"), old(TOKEN), { error: { status: TOKEN, details: [{ reason: `Bearer ${TOKEN}` }] } }]) {
      const e = googleError(403, b, ID); expect(`${e.message} ${e.code} ${e.fixUrl}`).not.toMatch(/ya29|secret|Bearer/);
    }
    expect(windowError(TOKEN).code).toBe("unknown");
  });
  it("explains Google's window", () => {
    expect(windowError("popup_closed").message).toMatch(/test users/);
    expect(windowError("access_denied")).toMatchObject({ code: "access_denied", reason: "denied" });
  });
  it("asks only to read Gmail", () => expect(GMAIL_SCOPE).toBe("https://www.googleapis.com/auth/gmail.readonly"));
});

describe("speed limit", () => {
  const reply = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body }) as Response;
  it("waits and tries again, then gives up with the reason", async () => {
    const waits: number[] = [], wait = async (ms: number) => { waits.push(ms); };
    const f = vi.fn().mockResolvedValueOnce(reply(403, old("userRateLimitExceeded"))).mockResolvedValueOnce(reply(200, { ok: 1 }));
    vi.stubGlobal("fetch", f);
    expect(await gmailGet("u", "t1", 1, undefined, wait)).toEqual({ ok: 1 }); expect(waits).toEqual([2000]);
    vi.stubGlobal("fetch", vi.fn(async () => reply(429, null)));
    await expect(gmailGet("u", "t2", 1, undefined, wait)).rejects.toMatchObject({ reason: "rate", code: "HTTP 429" });
  });
  it("does not retry a real refusal", async () => {
    const f = vi.fn(async () => reply(403, disabled)); vi.stubGlobal("fetch", f);
    await expect(gmailAddress("t3")).rejects.toMatchObject({ reason: "api_off" }); expect(f).toHaveBeenCalledTimes(1);
  });
  it("never passes Gmail's allowance in any minute", async () => {
    let t = 0; const log: number[] = [], pace = pacer(() => t, async (ms) => { t += ms; });
    for (let i = 0; i < 500; i++) { await pace(60); log.push(t); t += 5; }
    for (const at of log) expect(log.filter((x) => x >= at && x < at + 60_000).length * 60).toBeLessThanOrEqual(PER_MINUTE);
    expect(t).toBeLessThan(6 * 60_000);
  });
  it("stops at once when the user stops it", async () => {
    const c = new AbortController(); vi.stubGlobal("fetch", vi.fn(async () => reply(429, null)));
    const p = fetchMails("t4", "2026-12-01", c.signal, () => {}); setTimeout(() => c.abort(), 30);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
});
