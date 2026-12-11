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

### API

```bash
pnpm api   # open http://127.0.0.1:3000 for the home page, /wallets for the Wallets page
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
