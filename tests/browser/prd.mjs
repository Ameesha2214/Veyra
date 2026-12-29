/** PRD checks in a real browser, on a copy without accounts. Usage: node tests/browser/prd.mjs <url> <folder with statements>
 *  Start the copy with NEXT_PUBLIC_GOOGLE_CLIENT_ID=test so that Gmail can be tried against a stand-in. */
import { chromium } from "playwright-core";
import { join } from "node:path";
const [B, F] = process.argv.slice(2), file = (n) => join(F, n), results = [];
const browser = await chromium.launch({ channel: "chrome" });
const has = (x, why) => { if (!x) throw Error(why); };

async function check(id, name, fn, { setup = true, width = 390 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, locale: "en-IN", timezoneId: "Asia/Kolkata", permissions: ["notifications"] });
  const p = await ctx.newPage(); p.setDefaultTimeout(8000);
  const errors = []; p.on("pageerror", (e) => errors.push(e.message));
  const u = {
    p, ctx,
    box: (l) => p.getByLabel(l).and(p.locator("input,select")),
    see: (t) => p.getByText(t).first().waitFor(),
    press: (n) => p.getByRole("button", { name: n, exact: typeof n === "string" }).first().click(),
    data: () => p.evaluate(() => JSON.parse(localStorage["veyra:data"])),
    add: async (amount, to, more = async () => {}) => { await u.press("Add"); await u.box("Amount (₹)").fill(amount); await u.box("Paid to").fill(to); await more(); await u.press("Save"); await p.locator("dialog").waitFor({ state: "detached" }); },
    upload: async (n) => { await p.goto(B + "/import"); await p.locator("input[type=file]").setInputFiles(file(n)); },
    save: async () => { await u.see("Check before saving"); await u.press(/^Save \d+ new/); await u.see(/ added\./); },
  };
  try {
    if (setup) { await p.goto(B); await u.box(/Cash you have/).fill("2000"); await u.press("Next: set a budget"); await u.box("Groceries").first().fill("5000"); await u.box("Food delivery").first().fill("1000"); await u.press("Set budget"); await u.see("safe to spend"); }
    await fn(u); has(!errors.length, "page error: " + errors[0]);
    results.push([id, "PASS", name]);
  } catch (e) { results.push([id, "FAIL", name, e.message.split("\n").slice(0, 3).join(" ").slice(0, 200)]); }
  await ctx.close();
}

const all = [
  () => check("B01", "US-03 starts with typed entry only, no other source needed", async (u) => { await u.add("200", "Dmart"); await u.see("₹4,800 left"); }),
  () => check("B02", "Empty month: 'No expenses yet', full budget, both buttons", async (u) => { await u.see("No expenses yet"); await u.see("₹5,000 left"); has(await u.p.getByRole("button", { name: "Add an expense" }).count() && await u.p.getByRole("link", { name: "Upload a statement" }).count(), "buttons missing"); }),
  () => check("B03", "US-02 and US-08 a cash expense shows its account and lowers cash", async (u) => { await u.add("300", "Kirana", () => u.box("Paid from").selectOption({ label: "Cash" })); await u.see("₹1,700"); await u.p.goto(B + "/spending"); await u.see(/Groceries, Cash/); }),
  () => check("B04", "Cash below zero asks whether a withdrawal is missing", async (u) => { await u.add("2500", "Kirana", () => u.box("Paid from").selectOption({ label: "Cash" })); await u.see(/Is a withdrawal missing/); }),
  () => check("B05", "US-05 one statement twice leaves the total unchanged", async (u) => { await u.upload("dec.pdf"); await u.save(); const a = (await u.data()).transactions.length; await u.upload("dec.pdf"); await u.save(); has((await u.data()).transactions.length === a, "records were added again"); }),
  () => check("B06", "Every statement row is shown before anything is saved", async (u) => { await u.upload("dec.pdf"); await u.see("Check before saving"); has(await u.p.locator("ul.ledger > li").count() === 6, "not every row is listed"); has((await u.data()).transactions.length === 0, "saved too early"); }),
  () => check("B07", "Wrong, empty and damaged files are explained and can be retried", async (u) => { for (const [f, m] of [["photo.pdf", /not a PDF/], ["empty.pdf", /empty/], ["broken.pdf", /could not be opened|damaged|no readable|no transactions/]]) { await u.upload(f); await u.see(m); } await u.p.locator("input[type=file]").setInputFiles(file("dec.pdf")); await u.see("Check before saving"); }),
  () => check("B08", "A PDF password opens the file and is never sent or stored", async (u) => { const sent = []; u.p.on("request", (r) => sent.push(r.url() + (r.postData() ?? ""))); await u.upload("locked.pdf"); await u.box(/Password for this PDF/).fill("open-sesame"); await u.press("Open statement"); await u.save(); const kept = await u.p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })); has(!kept.includes("open-sesame") && !sent.some((x) => x.includes("open-sesame")), "password leaked"); }),
  () => check("B09", "US-06 different amounts appear side by side to choose from", async (u) => { await u.add("3000", "Bigbasket", () => u.box("Date").fill("2026-12-04")); await u.upload("dec.pdf"); await u.save(); await u.p.goto(B + "/review"); await u.see("Which amount is right?"); await u.see("You typed this in"); await u.see("Bank statement"); await u.press("Use ₹3,100"); await u.see("Counted once"); }),
  () => check("B10", "US-07 a category change can be undone", async (u) => { await u.add("400", "Swiggy"); await u.p.goto(B + "/spending"); await u.press(/Swiggy/); await u.box("Category").and(u.p.locator("dialog select")).selectOption({ label: "Eating out" }); await u.press("Save"); await u.press("Undo"); await u.p.goto(B); await u.see("₹600 left"); }),
  () => check("B11", "US-09 coverage shows the period, the last update and the gap", async (u) => { await u.upload("nov-part.pdf"); await u.save(); await u.upload("dec.pdf"); await u.save(); await u.p.goto(B + "/spending"); await u.see("Missing 11 Nov to 30 Nov"); await u.see(/Last updated/); await u.see(/1 Nov 2026 to 28 Dec 2026/); }),
  () => check("B12", "US-04 alerts in the app and in the browser, with the data date", async (u) => { await u.p.goto(B + "/settings"); await u.box(/Browser notifications/).click(); await u.p.waitForFunction(() => JSON.parse(localStorage["veyra:data"]).settings[0].browser_alerts); await u.p.goto(B); await u.add("950", "Swiggy"); await u.see(/has used 95%/); await u.p.waitForTimeout(500); const n = await u.p.evaluate(async () => (await (await navigator.serviceWorker.getRegistration()).getNotifications()).length); has(n === 1, `${n} browser notifications`); await u.p.goto(B + "/alerts"); await u.see(/using records up to/); }),
  () => check("B13", "US-17 muting stops alerts at once", async (u) => { await u.p.goto(B + "/settings"); await u.box("All notifications").selectOption("mute"); await u.p.goto(B); await u.add("950", "Swiggy"); await u.p.waitForTimeout(300); has((await u.data()).alerts.length === 0, "an alert was raised"); }),
  () => check("B14", "US-10 a past month shows original, updated and spent", async (u) => { await u.upload("nov-part.pdf"); await u.save(); await u.p.goto(B + "/budget"); await u.press("Nov 2026"); for (const h of ["Original", "Updated", "Spent"]) await u.p.getByRole("columnheader", { name: h }).waitFor(); }),
  () => check("B15", "US-18 a bill stays apart and moves to paid when its payment arrives", async (u) => { await u.p.goto(B + "/bills"); await u.press("Add a bill"); await u.box("Name").fill("Airtel"); await u.box("Amount (₹)").fill("799"); await u.press("Save bill"); await u.p.goto(B); await u.see("₹0 spent of ₹6,000"); await u.add("799", "Airtel"); await u.p.goto(B + "/bills"); await u.p.getByRole("heading", { name: "Paid" }).waitFor(); }),
  () => check("B16", "US-11 to US-13 stay silent on thin data and say what is missing", async (u) => { await u.p.goto(B + "/insights"); await u.see(/No suggestion this week\. Veyra needs/); await u.press("Biggest changes"); await u.see("Not enough to compare yet"); }),
  () => check("B17", "US-19 CSV download, then deletion that asks first and confirms", async (u) => { await u.add("100", "Dmart"); await u.p.goto(B + "/settings"); const dl = u.p.waitForEvent("download"); await u.press("Download CSV"); has((await dl).suggestedFilename().endsWith(".csv"), "not a CSV"); await u.press("Delete records"); has(await u.p.getByRole("button", { name: "Delete for good" }).isDisabled(), "no confirmation needed"); await u.box("Type DELETE to confirm").fill("DELETE"); await u.press("Delete for good"); await u.see("Your spending records have been deleted"); has((await u.data()).transactions.length === 0, "records remain"); }),
  () => check("B18", "Other currencies keep their symbol and stay out of totals", async (u) => { await u.press("Add"); await u.box("Amount (₹)").fill("20"); await u.box("Paid to").fill("Notion"); await u.press(/Split cost/); await u.box("Currency").fill("USD"); await u.press("Save"); await u.see("Not in totals"); await u.see("$20"); await u.see("₹0 spent of ₹6,000"); }),
  () => check("B19", "Invalid amounts and future dates are refused", async (u) => { await u.press("Add"); await u.box("Amount (₹)").fill("-5"); await u.press("Save"); await u.see(/above zero/); await u.box("Amount (₹)").fill("5"); await u.box("Date").fill("2027-06-01"); await u.press("Save"); await u.see(/not in the future/); }),
  () => check("B20", "US-14 Gmail asks permission per address, reads two addresses and two banks, and stops when turned off", async (u) => {
    let calls = 0; const b64 = (t) => Buffer.from(t).toString("base64url");
    const inbox = { "one@gmail.com": ["HDFC Bank InstaAlerts <alerts@hdfcbank.net>", "Dear Customer, Rs.412.50 has been debited from account 6789 to VPA swiggy@ybl SWIGGY on 12-12-26. Your UPI transaction reference number is 634612345002."], "two@gmail.com": ["ICICI Bank <alerts@icici.bank.in>", "Rs.300.00 has been debited from account 4321 to VPA d@ybl DMART on 13-12-26. Your UPI transaction reference number is 734612345002."] };
    // The stand-in for Google's window "picks" window.__pick, or the address it was asked for.
    await u.ctx.route("https://accounts.google.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{oauth2:{initTokenClient:(o)=>({requestAccessToken:(q)=>{window.__asked=q;setTimeout(()=>o.callback({access_token:window.__pick||q.login_hint,expires_in:3600,scope:o.scope}),50)}}),revoke:(t,d)=>{window.__revoked=t;d()}}}}` }));
    await u.ctx.route("https://gmail.googleapis.com/**", (r) => {
      calls++; const url = r.request().url(), who = r.request().headers().authorization.slice(7), [from, text] = inbox[who];
      const json = url.endsWith("/profile") ? { emailAddress: who } : /messages\/./.test(url) ? { internalDate: String(Date.now() - 864e5), payload: { headers: [{ name: "From", value: from }, { name: "Subject", value: "Alert" }, { name: "Message-ID", value: `<${who}>` }], mimeType: "text/plain", body: { data: b64(text) } } } : { messages: [{ id: "m-" + who }] };
      return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json });
    });
    const pick = (e) => u.p.evaluate((x) => { window.__pick = x; }, e), boxes = async () => (await u.data()).mailboxes;
    await u.p.goto(B + "/settings"); await u.press("Connect Gmail"); await u.see("What is read:"); await u.see("Why:");
    const go = u.p.getByRole("button", { name: "Continue to Google" }); has(await go.isDisabled(), "can continue without permission");
    await u.press("Not now"); has(calls === 0 && !(await boxes()).length, "something happened without permission");
    const connect = async (button, email) => { await pick(email); await u.press(button); await u.p.getByLabel(/I allow Veyra to read/).check(); if (process.env.SHOTS && email.startsWith("one")) await u.p.screenshot({ path: process.env.SHOTS + "/permission.png", fullPage: true }); await go.click(); await u.see(`found in ${email}`); };
    await connect("Connect Gmail", "one@gmail.com"); await u.see("Is HDFC Bank ••6789 yours?"); await u.box("Where HDFC Bank 6789 belongs").selectOption({ label: "It is my Bank account" }); await u.press("Yes, it is mine");
    await connect("Add another Gmail", "two@gmail.com"); await u.see("Is ICICI Bank ••4321 yours?"); if (process.env.SHOTS) { await u.p.getByText("Is ICICI Bank").scrollIntoViewIfNeeded(); await u.p.screenshot({ path: process.env.SHOTS + "/two.png" }); }
    has((await u.data()).transactions.filter((t) => !t.held).length === 1, "an unknown account was counted"); await u.press("Yes, it is mine");
    let d = await u.data(); has(d.transactions.length === 2 && d.transactions.every((t) => !t.held) && new Set(d.transactions.map((t) => t.account_id)).size === 2, "payments not filed under two accounts"); has((await boxes()).every((m) => m.allowed_at), "permission time not kept");
    has(!JSON.stringify(await u.p.evaluate(() => ({ ...localStorage, ...sessionStorage }))).includes("access_token"), "a key was stored");
    await u.press("Turn off one@gmail.com"); await u.see("Off. Not being read"); has(await u.p.evaluate(() => window.__revoked) === "one@gmail.com", "permission not handed back"); has((await boxes()).filter((m) => m.allowed_at).length === 1, "the other address was turned off too");
    await u.p.reload(); await u.see("Off. Not being read"); has(!await u.p.getByRole("button", { name: "Check one@gmail.com" }).count(), "can still be checked"); const n = calls; await u.p.waitForTimeout(400); has(calls === n, "read on its own");
    await pick("one@gmail.com"); await u.press("Check two@gmail.com"); await u.see("You picked one@gmail.com"); has(await u.p.evaluate(() => window.__asked.login_hint) === "two@gmail.com", "did not ask for the right address");
    await pick("two@gmail.com"); await u.press("Check two@gmail.com"); await u.see("No new payment emails in two@gmail.com"); has((await u.data()).transactions.length === 2, "counted twice");
    await u.p.goto(B); await u.see("₹4,700 left"); await u.see("₹587.50 left");
  }),
  () => check("B27", "Gmail refusals show Google's exact code and the real cause, never the key, and only gmail.readonly is asked for", async (u) => {
    let reply = { status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "key ya29.SECRET", errors: [{ reason: "accessNotConfigured" }], details: [{ reason: "SERVICE_DISABLED" }] } } };
    await u.ctx.route("https://accounts.google.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{oauth2:{initTokenClient:(o)=>{window.__o=o;return{requestAccessToken:(q)=>{window.__q=q;setTimeout(()=>window.__deny?o.error_callback({type:"popup_closed"}):o.callback({access_token:"ya29.SECRET",expires_in:3600,scope:o.scope}),50)}}},revoke:(t,d)=>d()}}}` }));
    await u.ctx.route("https://gmail.googleapis.com/**", (r) => r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, ...reply }));
    const go = async () => { await u.press("Connect Gmail"); await u.p.getByLabel(/I allow Veyra to read/).check(); await u.press("Continue to Google"); };
    await u.p.goto(B + "/settings"); await go(); await u.see(/Gmail API is not switched on/); await u.see("HTTP 403, PERMISSION_DENIED, SERVICE_DISABLED, accessNotConfigured");
    if (process.env.SHOTS) { await u.p.getByText("error code").scrollIntoViewIfNeeded(); await u.p.screenshot({ path: process.env.SHOTS + "/gerror.png" }); }
    has(!(await u.p.locator("body").innerText()).includes("ya29"), "the key is on screen"); has(!(await u.data()).mailboxes.length, "address saved after a refusal");
    const o = await u.p.evaluate(() => ({ scope: window.__o.scope, more: window.__o.include_granted_scopes })); has(o.scope === "https://www.googleapis.com/auth/gmail.readonly" && o.more === false, "asks for more than reading Gmail");
    reply = { status: 403, json: { error: { errors: [{ reason: "insufficientPermissions" }] } } }; await go(); await u.see("HTTP 403, insufficientPermissions"); await go(); await u.p.waitForTimeout(300); has(await u.p.evaluate(() => window.__q.prompt) === "consent", "does not offer the choice again");
    await u.p.evaluate(() => { window.__deny = true; }); await go(); await u.see(/closed before access was given/); await u.see("popup_closed");
  }),
  () => check("B28", "Email payments get their shop and category, and earlier unclear ones are repaired once", async (u) => {
    const b64 = (t) => Buffer.from(t).toString("base64url"), asked = [];
    const pay = (vpa, name, ref) => `Rs.250.00 is debited from your account ending 6789 towards VPA ${vpa} (${name}) on 12-12-26. UPI transaction reference no.: ${ref}.`;
    const inbox = { old1: pay("swiggy@ybl", "SWIGGY", "634612345002"), new1: pay("q9@ybl", "RAVI TEA STALL", "734612345002") };
    await u.ctx.route("https://accounts.google.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{oauth2:{initTokenClient:(o)=>({requestAccessToken:()=>setTimeout(()=>o.callback({access_token:"t",expires_in:3600,scope:o.scope}),50)}),revoke:(t,d)=>d()}}}` }));
    await u.ctx.route("https://gmail.googleapis.com/**", (r) => { const id = r.request().url().match(/messages\/(\w+)/)?.[1]; if (id) asked.push(id); const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }; if (id && !inbox[id]) return r.fulfill({ status: 404, headers: h, json: { error: { code: 404 } } }); return r.fulfill({ headers: h, json: r.request().url().endsWith("/profile") ? { emailAddress: "one@gmail.com" } : id ? { internalDate: String(Date.now() - 1000), payload: { headers: [{ name: "From", value: "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>" }, { name: "Subject", value: "UPI txn" }], mimeType: "text/plain", body: { data: b64(inbox[id]) } } } : { messages: [{ id: "new1" }] } }); });
    // Two payments stuck the way the earlier version left them; the email of the second is gone.
    await u.p.evaluate(() => { const d = JSON.parse(localStorage["veyra:data"]), a = d.accounts.find((x) => x.kind === "bank"); a.last4 = "6789"; a.name = "HDFC Bank"; const t = (id, amount) => ({ id: crypto.randomUUID(), user_id: a.user_id, created_at: "2026-12-20T00:00:00Z", account_id: a.id, date: "2026-12-12", time: null, amount, currency: "INR", direction: "out", kind: "expense", status: "settled", category_id: null, previous_category_id: null, merchant: "Hdfc Bank Instaalerts", note: "", source: "email", seen_in: ["email"], source_keys: ["gmail:" + id], ref: null, my_share: null, refund_of: null, pair_id: null, held: true, review: "email" }); d.transactions.push(t("old1", 25000), t("gone", 9900)); localStorage["veyra:data"] = JSON.stringify(d); });
    await u.p.goto(B + "/settings"); await u.press("Connect Gmail"); await u.p.getByLabel(/I allow Veyra to read/).check(); await u.press("Continue to Google"); await u.see("1 earlier payment now has its shop. 1 new found.");
    const d = await u.data(), food = d.categories.find((c) => c.key === "food_delivery").id, by = (k) => d.transactions.find((t) => t.source_keys.includes("gmail:" + k));
    has(d.transactions.length === 3 && by("old1").merchant === "Swiggy" && by("old1").category_id === food && !by("old1").held, "earlier payment not repaired"); has(by("new1").merchant === "Ravi Tea Stall" && !by("new1").held, "new payment not read"); has(by("gone").held, "a payment without its email changed");
    await u.press("Check one@gmail.com"); await u.see("No new payment emails"); has(asked.filter((x) => x === "gone").length === 1, "looked again more than once");
    await u.p.goto(B); await u.see("₹750 left"); await u.p.goto(B + "/review"); await u.see("Which category is this?"); await u.see("Ravi Tea Stall");
  }),
  () => check("B21", "R2 voice shows what it heard and saves only after confirming", async (u) => { await u.p.evaluate(() => { localStorage.setItem("veyra:voice-ok", "1"); window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { setTimeout(() => { this.onresult?.({ results: [Object.assign([{ transcript: "Spent 250 rupees on Swiggy" }], { isFinal: true })] }); this.onend?.(); }, 100); } stop() {} abort() { this.onend = null; } }; }); await u.press("Add by voice"); await u.see(/Heard: /); has((await u.data()).transactions.length === 0, "saved early"); await u.press("Save"); await u.see("₹750 left"); }),
  () => check("B22", "Risk: people who only type are reminded after a week without entries", async (u) => { await u.add("100", "Dmart", () => u.box("Date").fill("2026-12-05")); await u.p.goto(B); await u.see("Time for your weekly update"); await u.see(/latest record is from 5 Dec/); if (process.env.SHOTS) await u.p.screenshot({ path: process.env.SHOTS + "/reminder.png" }); await u.press("Nothing to add"); await u.p.getByText("Time for your weekly update").waitFor({ state: "detached" }); await u.p.reload(); await u.see("safe to spend"); has(!await u.p.getByText("Time for your weekly update").count(), "asked again"); }),
  () => check("B25", "US-19 deleting everything is confirmed on the next screen", async (u) => { await u.p.goto(B + "/settings"); await u.press("Delete everything"); await u.box("Type DELETE to confirm").fill("DELETE"); await u.press("Delete for good"); await u.see("Everything stored on this device has been deleted"); }),
  () => check("B26", "US-16 refund on a shared cost takes off only the user's share", async (u) => { await u.add("1000", "Dinner Place", async () => { await u.press(/Split cost/); await u.box("My share in rupees").fill("400"); }); await u.see("₹400 spent of ₹6,000"); await u.press("Add"); await u.box("Amount (₹)").fill("1000"); await u.box("Type").selectOption("refund"); await u.box("Description").fill("Dinner Place"); await u.box("Refund for").selectOption({ index: 1 }); await u.press("Save"); await u.see("₹0 spent of ₹6,000"); }),
  () => check("B23", "Every page fits a small phone", async (u) => { await u.upload("dec.pdf"); await u.save(); for (const r of ["", "spending", "budget", "insights", "import", "review", "bills", "alerts", "settings", "privacy"]) { await u.p.goto(`${B}/${r}`); await u.p.waitForTimeout(250); const w = await u.p.evaluate(() => document.documentElement.scrollWidth - innerWidth); has(w <= 0, `/${r} is ${w}px too wide`); } }, { width: 360 }),
  () => check("B24", "Says which features are limited when a bank is not supported", async (u) => { await u.p.goto(B + "/import"); await u.see(/not supported yet\. Add those payments by hand/); }),
];
// Three at a time keeps the computer responsive.
await Promise.all([0, 1, 2].map(async (k) => { for (let i = k; i < all.length; i += 3) await all[i](); }));
await browser.close();
for (const r of results.sort((a, b) => a[0].localeCompare(b[0]))) console.log(r.join(" | "));
console.log(`${results.filter((r) => r[1] === "PASS").length} of ${results.length} passed`);
process.exitCode = results.some((r) => r[1] === "FAIL") ? 1 : 0;
