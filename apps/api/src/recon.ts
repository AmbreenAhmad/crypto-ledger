import { Decimal, ZERO } from "@cryptoledger/core";
import { sha256, type Books, type ReconResult, type ReconRun } from "./store.js";

/**
 * Reconciliation: the books' quantity of an asset (in one wallet or all of them) at the end of a
 * day, against a balance the user recorded from a statement, explorer or node.
 */

const endOfDay = (day: string) => new Date(`${day}T23:59:59.999Z`);

/** Quantity the books hold of `asset` in `wallet` ("" = all wallets) at the end of `day`. */
export function bookQuantity(books: Books, asset: string, wallet: string, day: string): Decimal {
  return bookQuantityAt(books, asset, wallet, endOfDay(day).toISOString());
}

/** Quantity the books hold at an exact moment (ISO time). */
export function bookQuantityAt(books: Books, asset: string, wallet: string, end: string): Decimal {
  let q = ZERO;
  for (const t of books.transactions) {
    if (t.date > end || (wallet && t.wallet !== wallet)) continue;
    if (t.received?.asset === asset) q = q.plus(t.received.amount);
    if (t.sent?.asset === asset) q = q.minus(t.sent.amount);
    if (t.fee?.asset === asset) q = q.minus(t.fee.amount);
  }
  return q;
}

/** What the results depend on. When it changes, the last run is out of date. */
export function reconBasis(books: Books, cutoff: string | null): string {
  return sha256(JSON.stringify([books.transactions, books.extBalances, books.settings.reconTolerance, cutoff]));
}

/** The latest recorded balance per asset + wallet, at or before the cutoff day. */
function latestBalances(books: Books, cutoff: string | null) {
  const m = new Map<string, Books["extBalances"][number]>();
  for (const b of books.extBalances) {
    if (cutoff && b.asOf > cutoff) continue;
    const k = `${b.asset}\u0000${b.wallet}`;
    const cur = m.get(k);
    if (!cur || b.asOf > cur.asOf || (b.asOf === cur.asOf && b.recordedAt > cur.recordedAt)) m.set(k, b);
  }
  return [...m.values()].sort((a, b) => a.asset.localeCompare(b.asset) || a.wallet.localeCompare(b.wallet));
}

export function runRecon(books: Books, cutoff: string | null): ReconRun {
  const tol = new Decimal(books.settings.reconTolerance);
  const results: ReconResult[] = latestBalances(books, cutoff).map((b) => {
    const internal = bookQuantity(books, b.asset, b.wallet, b.asOf);
    const external = new Decimal(b.quantity);
    const diff = internal.minus(external);
    const pct = external.isZero() ? null : diff.div(external.abs()).mul(100);
    const matched = diff.abs().lte(tol);
    const status: ReconResult["status"] = matched ? "MATCHED" : internal.lt(0) ? "LEDGER_SHORTFALL" : "DIFFERENCE";
    const severity: ReconResult["severity"] = matched ? "none" : pct && pct.abs().lte(1) ? "low" : "high";
    return {
      asset: b.asset, wallet: b.wallet, asOf: b.asOf, internal: internal.toString(), external: external.toString(), diff: diff.toString(),
      pct: pct ? pct.toFixed(4) : null, source: b.source, evidence: b.evidence, status, severity,
    };
  });
  return { at: new Date().toISOString(), cutoff, basis: reconBasis(books, cutoff), results };
}

/** For the "Left to close" strip and the Dashboard. */
export function reconStatus(books: Books) {
  const r = books.recon;
  if (!r) return { state: "not_run" as const, open: 0, total: 0, at: null };
  if (r.basis !== reconBasis(books, r.cutoff)) return { state: "stale" as const, open: 0, total: r.results.length, at: r.at };
  const open = r.results.filter((x) => x.status !== "MATCHED").length;
  return { state: "current" as const, open, total: r.results.length, at: r.at };
}
