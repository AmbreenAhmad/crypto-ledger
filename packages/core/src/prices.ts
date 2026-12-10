import { Decimal } from "./decimal.js";
import type { Asset, PriceLookup } from "./types.js";

/**
 * In-memory price history. Lookup returns the latest price at or before the requested time,
 * within `maxAgeMs` (default 2 days), so daily closes work for intraday transactions.
 */
export class PriceTable {
  private series = new Map<Asset, { t: number; price: Decimal }[]>();

  constructor(private readonly maxAgeMs = 2 * 86_400_000) {}

  set(asset: Asset, at: Date, price: Decimal | string | number): this {
    const s = this.series.get(asset) ?? [];
    s.push({ t: at.getTime(), price: new Decimal(price) });
    s.sort((a, b) => a.t - b.t);
    this.series.set(asset, s);
    return this;
  }

  get(asset: Asset, at: Date): Decimal | undefined {
    const s = this.series.get(asset);
    if (!s?.length) return undefined;
    const t = at.getTime();
    // Binary search for the last point <= t.
    let lo = 0;
    let hi = s.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid]!.t <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found < 0) return undefined;
    const point = s[found]!;
    return t - point.t <= this.maxAgeMs ? point.price : undefined;
  }

  lookup: PriceLookup = (asset, at) => this.get(asset, at);
}
