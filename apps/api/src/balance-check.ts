import { Decimal, ZERO } from "@cryptoledger/core";
import { bookQuantityAt } from "./recon.js";
import { EVM_RPC } from "./live.js";
import type { Books } from "./store.js";

/**
 * Balance check: for one wallet, the balance the blockchain's public API reports against the
 * balance the software calculates from the wallet's transactions, per token. The blockchain is
 * the real balance; when they differ, the books are missing something, and the hints below say
 * where to look.
 */

const legsOf = (t: Books["transactions"][number]) => [t.sent?.asset, t.received?.asset, t.fee?.asset];

/** Per wallet and token: the latest balance read from the network against the books at that moment. */
export function walletRows(b: Books, wallet: string) {
  const tol = new Decimal(b.settings.reconTolerance);
  const read = b.walletBalances.filter((x) => x.wallet === wallet);
  const at = read[0]?.at;
  const bookAssets = new Set(b.transactions.filter((t) => t.wallet === wallet).flatMap(legsOf).filter(Boolean) as string[]);
  bookAssets.delete(b.settings.baseCurrency);
  const assets = [...new Set([...read.map((x) => x.asset), ...(at ? bookAssets : [])])].sort();
  return assets.map((asset) => {
    const r = read.find((x) => x.asset === asset);
    const books = bookQuantityAt(b, asset, wallet, at ?? new Date().toISOString());
    if (!r) return { wallet, asset, books: books.toFixed(), api: null, diff: null, at: at ?? null, source: null, status: "NOT_READ" as const };
    const diff = books.minus(r.quantity);
    return { wallet, asset, books: books.toFixed(), api: r.quantity, diff: diff.toFixed(), at: r.at, source: r.source, status: diff.abs().lte(tol) ? ("MATCHED" as const) : ("DIFFERENCE" as const) };
  });
}

export type Verdict = "MATCHED" | "MISSING_IN" | "MISSING_OUT" | "NOT_READ";

/** What the software knows about one token in one wallet: its transactions, and where its balance first went below zero. */
function tokenStory(b: Books, wallet: string, asset: string, until: string) {
  const txs = b.transactions.filter((t) => t.wallet === wallet && t.date <= until && legsOf(t).includes(asset)).sort((x, y) => x.date.localeCompare(y.date));
  let q = ZERO;
  let firstNegative: { date: string; txHash: string | null; description: string | null; balance: string } | null = null;
  let negatives = 0;
  for (const t of txs) {
    if (t.received?.asset === asset) q = q.plus(t.received.amount);
    if (t.sent?.asset === asset) q = q.minus(t.sent.amount);
    if (t.fee?.asset === asset) q = q.minus(t.fee.amount);
    if (q.isNegative()) {
      negatives++;
      firstNegative ??= { date: t.date, txHash: t.txHash ?? null, description: t.description ?? null, balance: q.toFixed() };
    }
  }
  // The same transaction hash with the same amounts more than once looks like a double import.
  const seen = new Map<string, number>();
  for (const t of txs) {
    if (!t.txHash) continue;
    const k = JSON.stringify([t.txHash.toLowerCase(), t.sent, t.received, t.fee]);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const duplicates = [...seen.values()].reduce((n, c) => n + (c > 1 ? c - 1 : 0), 0);
  return {
    transactions: txs.length,
    first: txs[0]?.date ?? null,
    last: txs.at(-1)?.date ?? null,
    firstNegative,
    // How many times the running balance sat below zero (each one is a sale with nothing to sell).
    negatives,
    duplicates,
  };
}

/** The full Balance check for one wallet, from the latest reading saved by Check / Refresh balances. */
export function balanceCheck(b: Books, wallet: string) {
  const rows = walletRows(b, wallet);
  const readAt = rows.find((r) => r.at)?.at ?? null;
  const until = readAt ?? new Date().toISOString();
  const tokens = rows.map((r) => {
    const story = tokenStory(b, wallet, r.asset, until);
    let verdict: Verdict;
    if (r.status === "NOT_READ") verdict = "NOT_READ";
    else if (r.status === "MATCHED") verdict = "MATCHED";
    else verdict = new Decimal(r.diff!).isNegative() ? "MISSING_IN" : "MISSING_OUT";
    // diff = software − blockchain; "gap" is how much is missing, always positive.
    return { asset: r.asset, blockchain: r.api, software: r.books, difference: r.diff, gap: r.diff === null ? null : new Decimal(r.diff).abs().toFixed(), verdict, ...story };
  });
  const all = b.transactions.filter((t) => t.wallet === wallet).map((t) => t.date).sort();
  return {
    wallet,
    readAt,
    source: rows.find((r) => r.source)?.source ?? null,
    tolerance: b.settings.reconTolerance,
    range: { first: all[0] ?? null, last: all.at(-1) ?? null, transactions: all.length },
    summary: {
      matched: tokens.filter((t) => t.verdict === "MATCHED").length,
      different: tokens.filter((t) => t.verdict === "MISSING_IN" || t.verdict === "MISSING_OUT").length,
      notRead: tokens.filter((t) => t.verdict === "NOT_READ").length,
    },
    tokens,
  };
}

/** Block explorers, for the "check it yourself" link next to the final balance. */
const EXPLORER: Record<string, { name: string; url: string }> = {
  Ethereum: { name: "Etherscan", url: "https://etherscan.io/address/" },
  Base: { name: "BaseScan", url: "https://basescan.org/address/" },
  "Arbitrum One": { name: "Arbiscan", url: "https://arbiscan.io/address/" },
  Optimism: { name: "Optimistic Etherscan", url: "https://optimistic.etherscan.io/address/" },
  "Polygon PoS": { name: "PolygonScan", url: "https://polygonscan.com/address/" },
  "BNB Smart Chain": { name: "BscScan", url: "https://bscscan.com/address/" },
  "Avalanche C-Chain": { name: "Snowtrace", url: "https://snowtrace.io/address/" },
  Bitcoin: { name: "mempool.space", url: "https://mempool.space/address/" },
  Stellar: { name: "StellarExpert", url: "https://stellar.expert/explorer/public/account/" },
};

/** The network's own coin (ETH on Ethereum, BTC on Bitcoin...), or null when the app doesn't know it. */
export function nativeCoin(network: string): string | null {
  return EVM_RPC[network]?.symbol ?? (network === "Bitcoin" ? "BTC" : network === "Stellar" ? "XLM" : null);
}

/**
 * The wallet's final balance of its own coin, to compare with the explorer's Overview
 * (for example Etherscan's "ETH Balance"). "software" counts every transaction in the books,
 * up to today; "blockchain" is the last reading from the network.
 */
export function finalBalance(b: Books, wallet: string, network: string, address: string) {
  const coin = nativeCoin(network);
  const ex = EXPLORER[network];
  const explorer = ex && address ? { name: ex.name, url: ex.url + encodeURIComponent(address) } : null;
  if (!coin) return null;
  const read = b.walletBalances.find((x) => x.wallet === wallet && x.asset === coin);
  const software = bookQuantityAt(b, coin, wallet, new Date().toISOString());
  const diff = read ? software.minus(read.quantity) : null;
  const tol = new Decimal(b.settings.reconTolerance);
  return {
    coin,
    software: software.toFixed(),
    blockchain: read?.quantity ?? null,
    readAt: read?.at ?? null,
    difference: diff?.toFixed() ?? null,
    matches: diff ? diff.abs().lte(tol) : null,
    explorer,
  };
}
