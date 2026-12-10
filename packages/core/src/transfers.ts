import { Decimal } from "./decimal.js";
import type { Transaction } from "./types.js";

export interface MatchOptions {
  /** Max time between withdrawal and deposit. Default 24 hours. */
  windowMs?: number;
  /** Max share of the sent amount that may be lost to network fees. Default 0.05 (5%). */
  tolerance?: number;
}

export interface TransferMatch {
  withdrawalId: string;
  depositId: string;
}

/**
 * Pairs unmatched crypto withdrawals with deposits of the same asset in another of the user's
 * wallets, so moves between own wallets are not treated as disposals. Returns the merged
 * transaction list (pairs replaced by one "internal_transfer") and the matches made.
 * Pairs by tx hash first, then by closest time within the window.
 */
export function matchTransfers(
  txs: Transaction[],
  opts: MatchOptions = {},
): { transactions: Transaction[]; matches: TransferMatch[] } {
  const windowMs = opts.windowMs ?? 24 * 3_600_000;
  const tol = new Decimal(opts.tolerance ?? 0.05);

  const isOut = (t: Transaction) => t.sent && !t.received && !t.label;
  const isIn = (t: Transaction) => t.received && !t.sent && !t.label;
  const outs = txs.filter(isOut).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  const ins = txs.filter(isIn);
  const used = new Set<string>();
  const merged = new Map<string, Transaction>();
  const matches: TransferMatch[] = [];

  const fits = (o: Transaction, i: Transaction) => {
    if (used.has(i.id) || i.wallet === o.wallet) return false;
    if (i.received!.asset !== o.sent!.asset) return false;
    const dt = i.timestamp.getTime() - o.timestamp.getTime();
    if (dt < 0 || dt > windowMs) return false;
    const sent = o.sent!.amount;
    const got = i.received!.amount;
    return got.lte(sent) && got.gte(sent.mul(new Decimal(1).minus(tol)));
  };

  for (const o of outs) {
    const candidates = ins.filter((i) => fits(o, i));
    const byHash = o.txHash ? candidates.find((i) => i.txHash === o.txHash) : undefined;
    const best =
      byHash ??
      candidates.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())[0];
    if (!best) continue;
    used.add(best.id);
    used.add(o.id);
    matches.push({ withdrawalId: o.id, depositId: best.id });
    merged.set(o.id, {
      ...o,
      id: `${o.id}+${best.id}`,
      received: best.received,
      toWallet: best.wallet,
      fee: o.fee ?? best.fee,
      label: "internal_transfer",
      description: o.description ?? `Transfer ${o.wallet} -> ${best.wallet}`,
    });
  }

  const transactions: Transaction[] = [];
  for (const t of txs) {
    if (merged.has(t.id)) transactions.push(merged.get(t.id)!);
    else if (!used.has(t.id)) transactions.push(t);
  }
  return { transactions, matches };
}
