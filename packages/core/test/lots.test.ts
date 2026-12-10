import { describe, expect, it } from "vitest";
import { LotBook, d } from "../src/index.js";

describe("LotBook", () => {
  it("splits lots proportionally and never consumes lots acquired later", () => {
    const b = new LotBook("FIFO", "wallet");
    b.add({ asset: "BTC", wallet: "W", amount: d(2), costBasis: d(100), acquiredAt: new Date("2024-01-01"), sourceTxId: "a" });
    b.add({ asset: "BTC", wallet: "W", amount: d(1), costBasis: d(90), acquiredAt: new Date("2024-03-01"), sourceTxId: "b" });
    const slices = b.take("BTC", "W", d(2.5), new Date("2024-02-01"), "s");
    expect(slices).toHaveLength(2);
    expect(slices[0]!.costBasis.toString()).toBe("100");
    expect(slices[1]!.missingBasis).toBe(true);
    expect(b.openLots()).toHaveLength(1);
  });

  it("isolates pools per wallet but not in universal mode", () => {
    const mk = (pooling: "wallet" | "universal") => {
      const b = new LotBook("FIFO", pooling);
      b.add({ asset: "ETH", wallet: "A", amount: d(1), costBasis: d(10), acquiredAt: new Date("2024-01-01"), sourceTxId: "a" });
      return b.take("ETH", "B", d(1), new Date("2024-02-01"), "s");
    };
    expect(mk("wallet")[0]!.missingBasis).toBe(true);
    expect(mk("universal")[0]!.missingBasis).toBe(false);
  });
});
