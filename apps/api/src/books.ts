import {
  ACCOUNTS,
  Decimal,
  PriceTable,
  ZERO,
  classify,
  holdings,
  matchTransfers,
  runLedger,
  sum,
  walletSummary,
  type PriceLookup,
  type Warning,
} from "@cryptoledger/core";
import { reconStatus } from "./recon.js";
import { isSpamTx } from "./spam.js";
import { toEngineTx, type Books, type StoredTx } from "./store.js";

/**
 * Everything the pages show, worked out from the books with the accounting engine in
 * packages/core. Values go to the browser as strings so no precision is lost.
 */

const str = (v?: Decimal) => (v === undefined ? null : v.toString());
const REVIEW_CODES = new Set<Warning["code"]>(["MISSING_BASIS", "UNSUPPORTED", "UNBALANCED"]);

/** Price table for engine lookups: a price counts from its UTC day until `priceMatchDays` days later. */
export function priceTable(books: Books): PriceTable {
  const t = new PriceTable((books.settings.priceMatchDays + 1) * 86_400_000 - 1);
  for (const p of books.prices) t.set(p.asset, new Date(`${p.date}T00:00:00Z`), p.price);
  return t;
}

/** Latest recorded price per asset, at or before `at`, however old: for current valuations. */
export function latestPrices(books: Books, at = new Date()): Map<string, { price: Decimal; date: string }> {
  const out = new Map<string, { price: Decimal; date: string }>();
  const limit = at.toISOString().slice(0, 10);
  for (const p of books.prices) {
    if (p.date > limit) continue;
    const cur = out.get(p.asset);
    if (!cur || p.date >= cur.date) out.set(p.asset, { price: new Decimal(p.price), date: p.date });
  }
  return out;
}

export function compute(books: Books, method: Books["settings"]["method"] = books.settings.method) {
  const base = books.settings.baseCurrency;
  const prices = priceTable(books);
  // Fake and spam tokens are shown in the books but never counted.
  const raw = books.transactions.filter((t) => !isSpamTx(t)).map(toEngineTx);
  const { transactions, matches } = matchTransfers(raw);
  const result = runLedger(
    transactions,
    { baseCurrency: base, method, pooling: books.settings.pooling },
    prices.lookup,
  );
  // Warnings name the merged id "a+b" for matched transfers; point them at both records.
  const warningsByTx = new Map<string, Warning[]>();
  for (const w of result.warnings)
    for (const id of w.txId.split("+")) warningsByTx.set(id, [...(warningsByTx.get(id) ?? []), w]);
  const transferIds = new Map<string, "out" | "in">();
  for (const m of matches) {
    transferIds.set(m.withdrawalId, "out");
    transferIds.set(m.depositId, "in");
  }
  return { base, prices, raw, transactions, matches, result, warningsByTx, transferIds };
}

export type Computed = ReturnType<typeof compute>;

export interface TxRow {
  id: string;
  date: string;
  type: string;
  status: { categorized: boolean; priceNeeded: boolean; review: boolean };
  wallet: string;
  asset: string | null;
  sent: { asset: string; amount: string } | null;
  received: { asset: string; amount: string } | null;
  fee: { asset: string; amount: string } | null;
  runningBalance: string | null;
  price: string | null;
  value: string | null;
  /** The value typed in or imported for the whole transaction, if any. */
  storedValue: string | null;
  feeValue: string | null;
  label: string | null;
  category: string | null;
  contactId: string | null;
  description: string | null;
  txHash: string | null;
  source: string;
  warnings: string[];
}

/** One row per saved transaction, oldest first, with type, running balance, price and value. */
export function transactionRows(books: Books, c: Computed = compute(books)): TxRow[] {
  const { base, prices } = c;
  const sorted = [...books.transactions].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  const running = new Map<string, Decimal>();
  const move = (wallet: string, asset: string, delta: Decimal) => {
    const k = `${wallet}\u0000${asset}`;
    const v = (running.get(k) ?? ZERO).plus(delta);
    running.set(k, v);
    return v;
  };
  return sorted.map((t: StoredTx) => {
    const tx = toEngineTx(t);
    let type: string;
    const spam = isSpamTx(t);
    const dir = c.transferIds.get(t.id);
    if (spam) type = "spam";
    else if (dir) type = dir === "out" ? "transfer_out" : "transfer_in";
    else {
      try {
        type = classify(tx, base);
      } catch {
        type = "unknown";
      }
    }
    const main = tx.received && tx.received.asset !== base ? tx.received : tx.sent && tx.sent.asset !== base ? tx.sent : tx.received ?? tx.sent;
    if (tx.sent) move(t.wallet, tx.sent.asset, tx.sent.amount.neg());
    if (tx.received) move(t.wallet, tx.received.asset, tx.received.amount);
    if (tx.fee) move(t.wallet, tx.fee.asset, tx.fee.amount.neg());
    const runningBalance = main ? running.get(`${t.wallet}\u0000${main.asset}`) : undefined;

    const unitPrice = (asset: string): Decimal | undefined => {
      if (asset === base) return new Decimal(1);
      if (tx.value && main && main.asset === asset && main.amount.gt(0)) return tx.value.div(main.amount);
      if (tx.sent?.asset === base && tx.received?.asset === asset && tx.received.amount.gt(0))
        return tx.sent.amount.div(tx.received.amount);
      if (tx.received?.asset === base && tx.sent?.asset === asset && tx.sent.amount.gt(0))
        return tx.received.amount.div(tx.sent.amount);
      return prices.get(asset, tx.timestamp);
    };
    const price = main ? unitPrice(main.asset) : undefined;
    const feePrice = tx.fee ? unitPrice(tx.fee.asset) : undefined;
    const warnings = c.warningsByTx.get(t.id) ?? [];
    return {
      id: t.id,
      date: t.date,
      type,
      status: {
        categorized: spam || !!t.category,
        priceNeeded: !spam && (warnings.some((w) => w.code === "MISSING_PRICE") || (!!main && main.asset !== base && !price)),
        review: !spam && warnings.some((w) => REVIEW_CODES.has(w.code)),
      },
      wallet: t.wallet,
      asset: main?.asset ?? null,
      sent: t.sent ?? null,
      received: t.received ?? null,
      fee: t.fee ?? null,
      runningBalance: str(runningBalance),
      price: str(price),
      value: str(main && price ? price.mul(main.amount) : undefined),
      storedValue: t.value ?? null,
      feeValue: str(tx.fee && feePrice ? feePrice.mul(tx.fee.amount) : undefined),
      label: t.label ?? null,
      category: t.category ?? null,
      contactId: t.contactId ?? null,
      description: t.description ?? null,
      txHash: t.txHash ?? null,
      source: t.source,
      warnings: warnings.map((w) => w.message),
    };
  });
}

/** Counts for the "Left to close" strip shown on every page. */
export function closeStrip(rows: TxRow[], books: Books) {
  return {
    priceNeeded: rows.filter((r) => r.status.priceNeeded).length,
    toCategorise: rows.filter((r) => !r.status.categorized).length,
    toReview: rows.filter((r) => r.status.review).length,
    reconciliation: reconStatus(books),
  };
}

export function dashboard(books: Books) {
  const c = compute(books);
  const rows = transactionRows(books, c);
  const now = new Date();
  const latest = latestPrices(books, now);
  const latestLookup: PriceLookup = (asset) => (asset === c.base ? new Decimal(1) : latest.get(asset)?.price);
  const hold = holdings(c.result, latestLookup, now);
  const priced = hold.filter((h) => h.marketValue);
  const total = sum(priced.map((h) => h.marketValue!));
  const unrealized = sum(priced.map((h) => h.unrealizedGain!));
  const realized = sum(c.result.disposals.map((x) => x.gain));
  const fees = sum(
    c.result.journal.flatMap((e) => e.lines.filter((l) => l.account === ACCOUNTS.fees).map((l) => l.debit.minus(l.credit))),
  );

  // Tax summary: the latest year with a disposal, else this year.
  const years = c.result.disposals.map((x) => x.disposedAt.getUTCFullYear());
  const year = books.settings.taxYear ?? (years.length ? Math.max(...years) : now.getUTCFullYear());
  const inYear = c.result.disposals.filter((x) => x.disposedAt.getUTCFullYear() === year);
  const part = (term: "short" | "long", sign: 1 | -1) =>
    sum(inYear.filter((x) => x.term === term && (sign > 0 ? x.gain.gt(0) : x.gain.lt(0))).map((x) => x.gain));

  const txCount = new Map<string, number>();
  for (const t of books.transactions) txCount.set(t.wallet, (txCount.get(t.wallet) ?? 0) + 1);

  return {
    leftToClose: closeStrip(rows, books),
    tiles: {
      totalPortfolio: total.toString(),
      unrealized: unrealized.toString(),
      unpricedAssets: hold.filter((h) => !h.marketValue).map((h) => h.asset),
      realized: realized.toString(),
      disposals: c.result.disposals.length,
      transactions: books.transactions.length,
      connections: books.wallets.length,
      totalFees: fees.toString(),
    },
    holdingsByAsset: hold.map((h) => ({
      asset: h.asset,
      amount: h.amount.toString(),
      price: str(latest.get(h.asset)?.price),
      priceDate: latest.get(h.asset)?.date ?? null,
      value: str(h.marketValue),
      costBasis: h.costBasis.toString(),
      unrealized: str(h.unrealizedGain),
      share: h.marketValue && total.gt(0) ? h.marketValue.div(total).mul(100).toFixed(1) : null,
    })),
    holdingsByWallet: walletSummary(c.result, c.transactions, latestLookup, now).map((w) => ({
      wallet: w.wallet,
      holdings: w.holdings.map((h) => ({
        asset: h.asset,
        amount: h.amount.toString(),
        value: str(h.marketValue),
        unrealized: str(h.unrealizedGain),
      })),
    })),
    distribution: books.wallets.map((w) => ({ wallet: w.name, color: w.color, transactions: txCount.get(w.name) ?? 0 })),
    taxSummary: {
      year,
      shortTermGains: part("short", 1).toString(),
      shortTermLosses: part("short", -1).toString(),
      longTermGains: part("long", 1).toString(),
      longTermLosses: part("long", -1).toString(),
      net: sum(inYear.map((x) => x.gain)).toString(),
    },
    status: {
      auditEntries: books.audit.length,
      recordedPrices: books.prices.length,
      method: books.settings.method,
      reconciliation: (() => {
        const r = reconStatus(books);
        return r.state === "not_run" ? "Not run" : r.state === "stale" ? "Out of date" : r.open ? `${r.open} of ${r.total} not matched` : `All ${r.total} matched`;
      })(),
      snapshots: books.snapshots.length,
      warnings: c.result.warnings.length,
    },
  };
}
