# Accounting design

## Principles

- **Transactions are the source of truth.** Lots, disposals and journal entries are derived by
  running the engine, so changing a method or fixing a transaction re-derives everything.
- **Exact decimals.** All quantities and money use arbitrary-precision decimals; values are only
  rounded when exported.
- **Every transaction posts one balanced journal entry.** The engine checks debits equal credits
  and raises an `UNBALANCED` warning otherwise.
- **Digital assets are carried at cost** (historical cost model). Unrealized gains are reported
  separately and not posted.

## Chart of accounts

| Code | Account | Notes |
| --- | --- | --- |
| 1000 | Cash | Sub-accounts per currency and wallet, e.g. `1000 Cash:USD:Coinbase` |
| 1200 | Digital Assets | At cost; sub-accounts per asset and wallet, e.g. `1200 Digital Assets:BTC:Ledger` (per asset only with universal pooling) |
| 1900 | Crypto Clearing | Unmatched deposits and withdrawals, fiat on/off ramps; reclassify in the GL |
| 4100 | Crypto Income | Staking, mining, airdrops, interest at market value when received |
| 4200 | Realized Gain/Loss on Digital Assets | Credit = gain, debit = loss |
| 6100 | Transaction Fees | Network and exchange fees that are not capitalized |
| 6200 | Lost and Gifted Digital Assets | Removed at cost |
| 6300 | Digital Asset Payments | Crypto spent on goods or services, at market value |

## Posting rules

| Kind | Entry |
| --- | --- |
| Buy (fiat to crypto) | Dr Digital Assets (price + fee) / Cr Cash |
| Sell (crypto to fiat) | Dr Cash / Cr Digital Assets (cost) / gain or loss on (proceeds - fee - cost) |
| Trade (crypto to crypto) | Dr Digital Assets received (market value + fee) / Cr Digital Assets sent (cost) / gain or loss |
| Income | Dr Digital Assets (market value) / Cr Crypto Income; that value becomes the lot's cost |
| Transfer between own wallets | Dr Digital Assets:to / Cr Digital Assets:from at cost; network fee is a disposal and expensed |
| Unmatched deposit | Dr Digital Assets (market value) / Cr Clearing |
| Unmatched withdrawal | Dr Clearing (market value) / Cr Digital Assets (cost) / gain or loss |
| Gift out, lost | Dr Lost and Gifted / Cr Digital Assets (cost); no gain |
| Payment (cost) | Dr Digital Asset Payments (market value) / Cr Digital Assets (cost) / gain or loss |

A fee paid in crypto is itself a disposal of that crypto at market value.

## Cost basis

- **FIFO**: oldest lots first. **LIFO**: newest first. **HIFO**: highest unit cost first.
- **Pooling**: `wallet` keeps separate lots per wallet (US rules from 2025 require
  wallet-by-wallet tracking); `universal` uses one pool per asset.
- A lot acquired after a disposal's time is never used for it.
- Selling more than held creates a zero-cost shortfall and a `MISSING_BASIS` warning, which usually
  means a missing import.
- Holding period: long-term when held more than `longTermDays` (365).
