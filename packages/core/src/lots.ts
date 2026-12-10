import { Decimal, ZERO } from "./decimal.js";
import type { Asset, CostBasisMethod, Lot } from "./types.js";

/** A slice taken from a lot: quantity and the cost basis that travels with it. */
export interface LotSlice {
  lot: Lot;
  amount: Decimal;
  costBasis: Decimal;
  /** True when no lot existed and a zero-cost shortfall slice was assumed. */
  missingBasis: boolean;
}

/**
 * Holds open lots per pool (wallet or universal) and asset, and removes quantity from them
 * using FIFO, LIFO or HIFO ordering. Pure in-memory; no pricing knowledge.
 */
export class LotBook {
  private pools = new Map<string, Lot[]>();
  private seq = 0;

  constructor(
    private readonly method: CostBasisMethod,
    private readonly pooling: "wallet" | "universal",
  ) {}

  private key(asset: Asset, wallet: string): string {
    return this.pooling === "wallet" ? `${wallet}\u0000${asset}` : `*\u0000${asset}`;
  }

  private pool(asset: Asset, wallet: string): Lot[] {
    const k = this.key(asset, wallet);
    let p = this.pools.get(k);
    if (!p) {
      p = [];
      this.pools.set(k, p);
    }
    return p;
  }

  add(lot: Omit<Lot, "id"> & { id?: string }): Lot {
    if (lot.amount.lte(0)) throw new Error(`Lot amount must be positive (tx ${lot.sourceTxId})`);
    const full: Lot = { ...lot, id: lot.id ?? `lot-${++this.seq}` };
    this.pool(full.asset, full.wallet).push(full);
    return full;
  }

  /** Lots in the order the configured method would consume them. */
  private ordered(pool: Lot[]): Lot[] {
    const byDate = (a: Lot, b: Lot) => a.acquiredAt.getTime() - b.acquiredAt.getTime();
    switch (this.method) {
      case "FIFO":
        return [...pool].sort(byDate);
      case "LIFO":
        return [...pool].sort((a, b) => -byDate(a, b));
      case "HIFO":
        return [...pool].sort((a, b) => {
          const c = b.costBasis.div(b.amount).cmp(a.costBasis.div(a.amount));
          return c !== 0 ? c : byDate(a, b);
        });
    }
  }

  /**
   * Removes `amount` of `asset` from the pool and returns the slices consumed.
   * Lots acquired after `at` are never consumed. A shortfall produces a zero-cost slice.
   */
  take(asset: Asset, wallet: string, amount: Decimal, at: Date, txId: string): LotSlice[] {
    const pool = this.pool(asset, wallet);
    const slices: LotSlice[] = [];
    let remaining = amount;
    for (const lot of this.ordered(pool)) {
      if (remaining.lte(0)) break;
      if (lot.acquiredAt.getTime() > at.getTime()) continue;
      const qty = Decimal.min(lot.amount, remaining);
      const cost = qty.eq(lot.amount) ? lot.costBasis : lot.costBasis.mul(qty).div(lot.amount);
      slices.push({ lot: { ...lot }, amount: qty, costBasis: cost, missingBasis: false });
      lot.amount = lot.amount.minus(qty);
      lot.costBasis = lot.costBasis.minus(cost);
      remaining = remaining.minus(qty);
    }
    // Drop exhausted lots.
    for (let i = pool.length - 1; i >= 0; i--) if (pool[i]!.amount.lte(0)) pool.splice(i, 1);

    if (remaining.gt(0)) {
      const lot: Lot = {
        id: `shortfall-${txId}-${asset}`,
        asset,
        wallet,
        amount: remaining,
        costBasis: ZERO,
        acquiredAt: at,
        sourceTxId: txId,
      };
      slices.push({ lot, amount: remaining, costBasis: ZERO, missingBasis: true });
    }
    return slices;
  }

  /** All open lots, optionally filtered by asset. */
  openLots(asset?: Asset): Lot[] {
    const out: Lot[] = [];
    for (const pool of this.pools.values())
      for (const lot of pool) if (!asset || lot.asset === asset) out.push({ ...lot });
    return out.sort((a, b) => a.acquiredAt.getTime() - b.acquiredAt.getTime());
  }
}
