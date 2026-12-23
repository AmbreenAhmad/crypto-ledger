# cryptoledger

A crypto accounting **subledger** for businesses and accountants. It imports wallet and exchange
activity, tracks cost-basis lots, calculates realized and unrealized gains, and posts every event
as balanced double-entry journal entries you can load into a general ledger.

> Status: early MVP. Base currency USD, US holding-period rules (long-term after 365 days).

## What it does today

| Area | Included |
| --- | --- |
| Imports | Generic CSV template (any exchange or wallet), price history CSV |
| Classification | Buy, sell, crypto-to-crypto trade, deposit, withdrawal, income (staking, mining, airdrop, interest), gift, lost, payment for goods/services, fee-only |
| Transfers | Automatic matching of withdrawals and deposits between your own wallets (tx hash, time window, fee tolerance) |
| Cost basis | FIFO, LIFO, HIFO; per-wallet or universal pools; lots move with their original date and cost on transfer |
| Fees | Capitalized into cost on buys/trades, deducted from proceeds on sells, expensed elsewhere; crypto fees are disposals |
| Subledger | Balanced journal entry per transaction, chart of accounts with per-asset/per-wallet sub-accounts |
| Reports | Realized gains (Form 8949-style), income, holdings with unrealized gain, trial balance, quantity and cost rollforward, journal export (CSV) |
| Interfaces | Command line tool and HTTP API |

Coming next: exchange-specific CSV parsers (Coinbase, Binance, Kraken), EVM wallet import by
address, automatic price fetching, Postgres persistence behind the API, and a web UI.

## Quick start

You need [Node.js 22+](https://nodejs.org) and [pnpm](https://pnpm.io) (`npm i -g pnpm`).

```bash
pnpm install
pnpm test                      # run the test suite
pnpm cli report --tx examples/transactions.csv --prices examples/prices.csv --to 2024-12-31
```

Reports are written to `./out/`: `disposals.csv`, `journal.csv`, `trial-balance.csv`,
`rollforward.csv`, `holdings.csv`, `warnings.csv`.

Options: `--method FIFO|LIFO|HIFO`, `--pooling wallet|universal`, `--from/--to YYYY-MM-DD`,
`--no-match` (disable transfer matching), repeat `--tx` for several files.

### The app (Tally-style)

```bash
pnpm api   # then open http://localhost:3000
```

The first visit asks you to create a sign-in (a name and a password of 8+ characters). After that,
every visit starts at the sign-in page. Only a salted scrypt hash of the password is kept, in
`data/users.json` (never committed). Sessions end after 12 hours or when the app restarts. Forgot the
password? Stop the app, rename `data/users.json`, start again and create a new sign-in; your books are kept.

After signing in you land on **Home**: the name, why Crypto Ledger exists, how it helps
customers, how it works in four steps, and links to every page. Your figures are on the Dashboard.
The full app is at http://localhost:3000/app.
**Help** (last in the menu) explains getting started, every page, the CSV files and common questions.

The app has a left-hand menu with the same groups and pages as Tally:
**Overview** (Dashboard) · **Manage** (Wallet/Bank Connection, Transactions, Contacts, Categories) ·
**Reports** · **Accounting** (Tax Engine, Journal Entries, Reconciliation) · **Intelligence**
(Prices, DeFi Positions) · **Compliance** (Audit Trail, Integrations, Database, Settings).
Every page shows the "Left to close" strip: prices needed, transactions to categorise, to review.

- **Dashboard:** Total Portfolio, Realized P&L, Transactions, Total Fees; Holdings by Asset (or by
  wallet & token); Connection Distribution; Tax Summary; System Status.
- **Wallet/Bank Connection:** add, edit and delete wallets, exchange and bank accounts (name, type,
  network, address, color). Deleting a wallet deletes its transactions first, then the wallet (one confirmation shows how many). **Check
  on-chain** / **Refresh balances** read the current balance of Bitcoin (mempool.space), Stellar
  (Horizon, all assets) and EVM wallets (Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB
  Smart Chain, Avalanche C-Chain via publicnode.com: the coin plus the main tokens such as USDC, USDT,
  DAI, WETH, WBTC, with decimals read from each contract) and compare it with the books.
  **Import history** (EVM wallets) brings in the wallet's coin transactions, internal (contract-to-
  wallet) coin transfers and ERC-20 token transfers from Etherscan's API V2, with one free key from
  https://etherscan.io/apidashboard (entered once, kept in `data/keys.json`, never in backups).
  You pick a From and To date first (either can be left empty); only transactions on those days
  (UTC) are added. Running it again only adds new transactions. After a first import with To left empty, **new transactions are fetched
  automatically each time you open the app**, from where the last read stopped (all but the last 10
  minutes, so Etherscan has every part of them); turn it off in Settings. NFTs are not read. Etherscan's free plan doesn't
  cover every network (for example Base, BNB Smart Chain and Avalanche); the app says so.
- **Transactions:** search, tabs (All, Uncategorized, Categorized, Price needed, To review), token and
  wallet filters, running balance, price and value per row; click a row for details; tick rows for
  bulk Actions (categorize, set contact or label, delete). More Actions: import transactions or
  prices CSV, export CSV, load sample data.
- **Contacts** and **Categories** (chart of accounts in 5 groups): add, edit, delete.
- **Reports:** view by Full Portfolio, one wallet or one asset, with From/To dates, and 6 tabs:
  Balance Report (Ending = Opening + Inflows − Outflows + Transfers In − Transfers Out − Fees, with
  a variance check against the ledger), Balance Sheet (at cost, Assets = Equity check, market value
  as a memo), Profit & Loss, Trial Balance & Ledger, Journal Entry Report, Categorized
  Transactions. Each has an Export CSV button.
- **Tax Engine:** FIFO / LIFO / HIFO (a what-if view), tax year, short- and long-term gains and
  losses; tabs Summary (with disposals by month), Disposals (Form 8949-style CSV), Open Lots, Wash
  Sales (information only).
- **Journal Entries:** every double-entry journal entry with a BALANCED check, by date or by GL account.
- **Reconciliation:** record balances from a statement, explorer or node (asset, wallet, quantity,
  date, source, evidence), then Run Reconciliation: each is compared with what the books hold at
  the end of that day (Matched / Difference / Ledger shortfall). Results go out of date when the
  books change; the "Left to close" strip shows the state. "By wallet & token: API balances"
  lists the balances read from the networks against the books at the moment they were read.
- **Prices:** a card per token (recorded, stale or missing), price history, the recorded prices
  table; record, edit, remove, import CSV, and download the missing prices as a CSV to fill in.
  **Get prices** fills every day a transaction needs a price (plus yesterday's close for what you
  hold) from the source you pick: Coinbase Exchange daily USD closes (no key), CoinMarketCap
  daily quotes (free key from https://pro.coinmarketcap.com, kept in `data/keys.json`; the free
  plan has about the last 12 months), or DefiLlama end-of-day prices (no key; finds tokens by the
  contract address seen by Import history, so it also covers small tokens). Days it can't get are
  listed, never guessed.
- **DeFi Positions:** import snapshots from a CSV template (Wallet, Protocol, Market, Kind, Asset,
  Quantity, As Of, Source, Evidence; kinds supplied, collateral, borrowed, lp, staked, reward,
  none). Tiles (Assets in DeFi, Borrowed, Net position, Unclaimed rewards, Protocols), one block
  per protocol, a Tie-out by asset (wallet balance read + net in DeFi against the books), and the
  imports list with Remove. Imports are all-or-nothing.
- **Audit Trail:** every change, with a SHA-256 hash chain that shows if an entry was altered;
  snapshots fingerprint the books at a moment (e.g. month-end close).
- **Integrations:** previews only, nothing is sent. QuickBooks and NetSuite journal entry shapes
  for your first entries, this app's API list, and proposed webhooks.
- **Database:** where the books are saved, table sizes, JSON backup download, restore (checked in
  full first), undo restore, and a Danger Zone clear that keeps a copy and the audit trail.
- **Settings:** cost basis method, lot pooling, tax year, price matching days, stale-price days,
  reconciliation tolerance, appearance, labels and a data summary.
- If `data/books.json` fails its checks when the app starts, the app stops and leaves the file
  untouched rather than loading part of it.
- Live data is only fetched when you press a button (and, for new EVM transactions, when you open the app), from the computer the app runs on; the
  public APIs used need no key, except Import history (a free Etherscan key). Other networks: import history as CSV.

Your books are saved to `data/books.json` in this folder after every change, so they are still
there after a restart. That folder is never committed to git. Set `DATA_FILE` to keep them elsewhere.
The original import-and-report page (its own in-memory data) is still at http://localhost:3000/classic.

### API

```bash
pnpm api   # the classic CSV routes below keep their data in memory; the app uses /api/*
curl -X POST -H 'content-type: text/csv' --data-binary @examples/transactions.csv localhost:3000/transactions/import
curl -X POST -H 'content-type: text/csv' --data-binary @examples/prices.csv localhost:3000/prices/import
curl 'localhost:3000/reports/summary?method=FIFO&to=2024-12-31'
curl 'localhost:3000/reports/journal.csv?from=2024-01-01&to=2024-12-31'
```

## Transaction CSV template

| Column | Meaning |
| --- | --- |
| Date | ISO date/time, UTC unless an offset is given |
| Wallet | Exchange account or wallet name |
| Sent Amount / Sent Currency | What left the wallet |
| Received Amount / Received Currency | What arrived |
| Fee Amount / Fee Currency | Fee paid |
| Value | Optional market value in base currency (otherwise taken from the fiat leg or price history) |
| Label | Optional: `staking`, `mining`, `airdrop`, `interest`, `income`, `gift_in`, `gift_out`, `lost`, `cost`, `internal_transfer` |
| Description, TxHash | Free text; TxHash helps transfer matching |

## Layout

```
packages/core       Pure accounting engine (no I/O): lots, ledger, transfers, reports, CSV export
packages/importers  CSV parsers that produce normalized transactions
packages/db         Postgres schema (Drizzle) and migrations
apps/cli            Command line tool
apps/api            HTTP API (Fastify)
docs/               Accounting design notes
examples/           Sample data
```

See [docs/accounting.md](docs/accounting.md) for the chart of accounts and posting rules.
