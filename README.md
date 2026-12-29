# Veyra

**A budgeting app for young salaried earners in India.** Veyra shows what is safe to spend, warns you before you go over a limit, and collects your payments from bank statements, Gmail alerts, voice or typing.

<p>
  <img src="docs/images/home.png" width="250" alt="Home screen: 4,840 rupees safe to spend, with a bar for each category">
  <img src="docs/images/spending.png" width="250" alt="Spending screen: payments by day with their category and account">
  <img src="docs/images/budget.png" width="250" alt="Budget screen: suggestions for staying within each limit">
</p>

The screenshots use made-up data.

> **Early test version.** The [live site](https://veyra-nine-gamma.vercel.app) is open to invited testers only. Anyone can run Veyra on their own computer with the steps below. Check its totals against your bank before relying on them.

## What it does

- **Budgets:** monthly limits by category, a "safe to spend" amount, and alerts as you get close to a limit.
- **HDFC Bank statements:** reads the PDF in your browser and checks every row against the running balance.
- **Gmail capture (optional):** finds payment alerts from several banks and Gmail addresses, then fills in the shop and category. If it is not sure, it asks.
- **Voice:** say "250 on Dmart, 200 on Swiggy yesterday" and get two records. English only for now.
- **No double counting:** matches the same payment across sources, and keeps transfers between your own accounts out of spending.
- **Also:** split expenses, refunds, cash, bills, several accounts, weekly insights and email alerts.

## Try it

You need [Node.js](https://nodejs.org) 24 or newer.

    git clone https://github.com/Ameesha2214/Veyra.git
    cd Veyra
    npm install
    npm run dev

Open http://localhost:3000. With no settings, there is no account to create and your records stay in your browser. Accounts, email alerts and Gmail need the [setup guide](docs/SETUP.md).

## Privacy

- Statement PDFs are read in your browser. The file is never uploaded.
- Gmail access is read-only and asked for separately for each address. Your browser reads the emails; Veyra saves the payment details, not the emails.
- With an account, records are stored in Supabase, and database rules let each person reach only their own.
- You can delete your account and records from the app.

## Built with

Next.js, React, TypeScript, Supabase and plain CSS.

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

## Tests

    npm test
    npm run typecheck

The tests include the database access rules, run in an embedded Postgres. [PRD-TEST-REPORT.md](PRD-TEST-REPORT.md) compares the app with its [product requirements](Veyra%20PRD.pdf).

## Known limits

- Only HDFC Bank account statements can be imported.
- Bank emails vary in wording, so some payments may need a shop or category from you.
- Google has not verified the app, so only listed test users can connect Gmail on the live site.
- Hindi voice entry is not supported yet.

## Security

Never commit `.env.local`, real statements or bank emails. Please do not post bank details or keys in an issue.
