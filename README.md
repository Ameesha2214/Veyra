# Veyra

Helps young salaried earners in India stay within a monthly budget. This is release 1 of the PRD (US-01 to US-19), plus voice entry in English.

## Try it now

    npm install
    npm run dev

Open http://localhost:3000. With no settings, Veyra runs on this device only: no account, records kept in the browser. Email alerts and Gmail need the setup below.

## Put it online for testers

1. **Supabase.** Create a project, open the SQL editor and run `supabase/schema.sql` once. In Authentication, keep sign-ups off until the invite list below is set up, and set the Site URL to your web address. Add testers under Authentication > Users > Add user > Create new user, with "Auto confirm" ticked, and give each one their temporary password privately. They can change it in Settings. Email invitations and sign-in links reach outside testers only after you add your own SMTP sender in Supabase, because the built-in one is for your own team and sends about two emails an hour.
2. **Settings.** Copy `.env.example` to `.env.local` and fill in the Supabase URL and anon (publishable) key. Never use the service role key.
3. **Email alerts (optional).** Fill in `SMTP_USER` and `SMTP_PASS`. A Gmail address with an app password is free. Set `APP_URL` to your web address, for the links in the emails. Alerts go to the address the person signs in with.
4. **Gmail capture (optional).** In Google Cloud, enable the Gmail API, set the consent screen to Testing, add every Gmail address that will be read, including second addresses (100 at most) and the `gmail.readonly` scope. Create a Web application OAuth client, add your web address as an authorised JavaScript origin, and put its ID in `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
5. **Vercel.** Import the project and add the same settings. The free Hobby plan is for non-commercial use only.

## Inviting testers

The list is the `invited_testers` table in Supabase. Supabase checks it on its server before it creates any user, so nobody else can sign up. It does not cover people you add yourself under Authentication > Users: that always works.

- **Set up once, in this order.** Run `supabase/changes/2026-12-29-invited-testers.sql`. In Authentication > Hooks, set "Before User Created" to the Postgres function `only_invited_testers`. Only then allow new sign-ups. Never switch the hook off while sign-ups are allowed.
- **Add a tester.** Table Editor > `invited_testers` > Insert row, type the email, Save. Capital letters and spaces do not matter.
- **Remove a tester.** Delete the row to stop a future sign-up. If they already have an account, delete it under Authentication > Users as well.
- **Confirmation emails.** Supabase's built-in sender only writes to members of your Supabase team, about two an hour. For anyone else, add your own SMTP sender under Authentication > Emails.

## When Gmail will not connect

Settings shows Google's own error code. It never shows a key.

| Code | Cause | Fix |
| --- | --- | --- |
| `SERVICE_DISABLED`, `accessNotConfigured` | The Gmail API is off in the project the client ID belongs to | Enable it there and wait a few minutes. The number at the start of the client ID is the project number |
| `ACCESS_TOKEN_SCOPE_INSUFFICIENT`, `insufficientPermissions`, `scope_missing` | Reading email was not allowed in Google's window | Connect again and allow it |
| `domainPolicy` | A work or school administrator blocks it | Ask them, or use a personal address |
| `rateLimitExceeded`, `userRateLimitExceeded`, `HTTP 429` | Too many emails at once | Veyra slows down and retries by itself |
| `popup_closed` after "Access blocked" | The address is not a Google test user | Add it in Google Cloud |

## Live version

https://veyra-nine-gamma.vercel.app, using the Supabase project `veyra` in Mumbai (`iaxsvfafeehkpvnhiutm`). To publish a change, run `npx vercel deploy --prod` in this folder.

## How it is put together

| Where | What |
| --- | --- |
| `src/lib/engine.ts` | The counting rules, budgets, cash in hand, alerts, coverage. `spendOf` is the only place that decides what counts as spending. |
| `src/lib/hdfc.ts`, `pdf.ts` | Reads HDFC account statements in the browser and checks each row against the running balance |
| `src/lib/reconcile.ts` | Duplicates, mismatches, transfers and refunds |
| `src/lib/gmail.ts` | Reads Gmail in the browser and turns emails into records |
| `src/lib/insights.ts` | Week comparison, weekly suggestion, budget reallocation, ways to cut back once a limit is close |
| `src/lib/voice.ts`, `src/components/Mic.tsx` | Turns spoken English into a record or a single value. The browser does the speech recognition. |
| `supabase/schema.sql` | Tables, access rules, all-or-nothing saves, instant deletion |
| `supabase/changes/` | Changes for databases made from an earlier `schema.sql`. Run them before publishing the matching app. |
| `supabase/metrics.sql` | North star, activation and warning response |

`npm test` runs the checks, including the database rules in an embedded Postgres. `npm run typecheck` checks the types.

## Rules for balances

- A balance is the last one the bank or the user gave, plus every record after that day. An account with no balance yet says so and is left out of the total.
- A transfer counts as the user's own when the statement row shows another account's last four digits, or the name on the statement. It is recorded on both accounts and never counts as spending.

## Rules chosen where the PRD was open

- A budget copied from last month becomes the "original" once saved, up to the 7th. After that, the copied limits are the original.
- A month has enough data when statements cover all of it with no gaps, or when the user presses "Every expense is in". Nothing for the month may be waiting for review.
- "Safe to spend" is what is left after this month's known bills.
- If one expense crosses several limits, only the highest alert is announced.
- Each Gmail address needs its own permission, and can be linked to one or more accounts. Turning one off leaves the others alone.
- An alert is matched to an account by bank and last four digits. If Veyra does not know the account, it asks, and nothing counts until the user answers.
- Emails that are not clear alerts from a known bank are held and not counted until confirmed.
