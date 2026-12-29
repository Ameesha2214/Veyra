# Veyra: PRD test cases and results

Tested on 29 December 2026 against `Veyra PRD.pdf`, using invented data. The five problems found were then fixed and the weekly reminder added, on the same day. Those changes are now on the live site.

| Set | Cases | Passed | What it covers |
| --- | --- | --- | --- |
| Rules (`tests/prd.test.ts`) | 62 | 61 | Counting, budgets, alerts, duplicates, refunds, email reading, insights |
| Browser (`tests/browser/prd.mjs`) | 26 | 26 | The app at phone width, in Chrome, on a copy without accounts |
| Live site | 8 | 7 | Load time, privacy, offline, deletion, switched-on services |

The one rule that does not pass is Hindi voice entry, which is not built. The 203 other automated tests also pass, 13 of them for these fixes and 10 for several banks and Gmail addresses.

The eight live checks, repeated after publishing. Passed: loads within 5 seconds, a visitor without sign-in cannot read records, an entry made offline is kept and then saved, account deletion removes the user, deletion is confirmed on screen, Gmail is switched on, and email alerts are switched on. Did not pass: opening without internet.

## Problems found, now fixed

| # | Problem | PRD item | Now |
| --- | --- | --- | --- |
| 1 | With two or more banks, a new expense could default to the wrong one | US-02 | Suggests the account you last paid from when typing, or else the first one you added |
| 2 | A refund on a shared cost took off the whole amount | US-16 | Takes off only the user's share, in proportion for part refunds. Older refunds are corrected when Veyra opens |
| 3 | A cancellation email left the upcoming bill in place | US-14 | The bill is removed. If one sender has several bills and it is unclear which is meant, none is |
| 4 | A card bill email was read as money received | US-14 | Read as a card bill payment, which lowers what is owed on the card |
| 5 | Nothing said that an account was deleted | US-19 | The next screen confirms it |

## Switched on, on the live site

| Feature | PRD item | Tested so far |
| --- | --- | --- |
| Gmail capture, with permission for each address, several addresses and several banks | US-14 | The real Google window opens. Reading emails was tested with a stand-in inbox, not a real one |
| Email alerts | US-04 | The real mail service accepted a first email. Arrival in a real inbox is not confirmed yet |

## Not implemented

| Feature | PRD release |
| --- | --- |
| Log of internal access to financial data | R1, privacy commitments |
| Opening the app without internet (an entry made while the page is open is kept and saved later) | Not asked for outright. The PRD asks for the last update time and a retry, and both work |
| Measuring time saved, load time and notification opt-outs | Success metrics |
| Voice entry in Hindi | R2 |
| Statements from banks other than HDFC | R2 |
| Receipt photos | R3 |
| US-20: grouping bill items into types such as dairy or vegetables | R3 |

Not software, but still needed before a public launch: legal check of the privacy notice and deletion, Google's approval for Gmail, and encrypted manual backups.

## Test cases by user story

| Story | Test case | Result |
| --- | --- | --- |
| US-01 | Create a category, set a limit, see what is safe after bills | Pass |
| US-02 | Totals combine every account; each expense shows its account | Pass |
| US-03 | Use the app with typed entry only | Pass |
| US-04 | Alerts at 70%, 90% and past 100%, once a month each, reset next month, not repeated after a limit change | Pass |
| US-04 | In-app and browser alerts, with the data date | Pass |
| US-04 | Email alerts at 70%, 90% and over budget, one email each | Pass with a stand-in mail server |
| US-05 | Same statement twice; same payment in bank and wallet | Pass |
| US-06 | Two amounts side by side, user picks | Pass |
| US-07 | Change a category, both budgets move, undo | Pass |
| US-08 | Cash expense updates the budget and lowers cash | Pass |
| US-09 | Period, last update and missing dates per account | Pass |
| US-10 | Original limit, updated limit and actual | Pass |
| US-11 | Purchases behind the largest weekly change | Pass |
| US-12 | One weekly suggestion with its purchases; silent on thin data | Pass |
| US-13 | Planned costs protected, total unchanged, approval needed | Pass |
| US-14 | Explains first, reads after consent, stops when turned off (stand-in Gmail) | Pass |
| US-14 | 15 email cases, such as salary, EMI, failed payment and renewal | Pass |
| US-15 | Transfers and withdrawals stay visible, not counted | Pass |
| US-16 | Spending falls only when the refund arrives | Pass |
| US-17 | Mute and snooze, by category or all, at once | Pass |
| US-18 | Bills stay apart, move to paid when payment is found | Pass |
| US-19 | CSV download; deletion asks first and is instant | Pass |
| Risks | Weekly reminder after 7 days without a new record, for people who only type | Pass |
| US-20 | Group bill items | Not built (R3) |
| Counting | Each of the 8 record types, failed and pending payments | Pass |
| Cash | 5,000 out and 1,200 spent leaves 3,800; carries over; can be corrected; asks about a missing withdrawal | Pass |
| Budget states | Empty month, new month, mid-month change, overspend, with the PRD's own numbers | Pass |
| Edge cases | Wrong, empty, damaged and locked files; other currencies; invalid amounts; split payments | Pass |
| Privacy | PDF password is never sent or stored; a visitor without sign-in cannot read records on the live site; users cannot see each other's records, tested on a local copy of the database | Pass |
| Speed | Live dashboard loads within 5 seconds | Pass: about 0.3 s, or 3 s on a simulated slow phone |
| Offline | Entry made offline is kept, then saved | Pass |
| Voice (R2) | English: shows what it heard, saves after confirming | Pass |

## Not tested

- Real HDFC statements, a real Gmail inbox and real bank emails
- A real voice
- Real alert emails
- Whether Veyra helps people stay within budget, which needs a month with testers

## Run the tests again

    npm test

For the browser checks, start a copy without accounts in one Git Bash window:

    NEXT_PUBLIC_SUPABASE_URL= NEXT_PUBLIC_SUPABASE_ANON_KEY= NEXT_PUBLIC_GOOGLE_CLIENT_ID=test npx next dev -p 3114

Then in another:

    node tests/browser/files.mts ./.prd-files
    npm run test:browser -- http://localhost:3114 ./.prd-files

The sample files use November and December 2026, so some browser checks need new dates from January 2027. Known gaps are marked `GAP` in `tests/prd.test.ts`. When one is fixed, the suite says so.
