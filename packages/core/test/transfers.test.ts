import { describe, expect, it } from "vitest";
import { matchTransfers, runLedger } from "../src/index.js";
import { amt, tx } from "./helpers.js";

describe("matchTransfers", () => {
  it("pairs a withdrawal with a matching deposit in another wallet", () => {
    const { transactions, matches } = matchTransfers([
      tx("2024-01-01", { id: "buy", wallet: "Exchange", sent: amt(100, "USD"), received: amt(1, "ETH") }),
      tx("2024-01-02T10:00:00Z", { id: "out", wallet: "Exchange", sent: amt(1, "ETH") }),
      tx("2024-01-02T10:05:00Z", { id: "in", wallet: "Metamask", received: amt(0.998, "ETH") }),
    ]);
    expect(matches).toEqual([{ withdrawalId: "out", depositId: "in" }]);
    expect(transactions).toHaveLength(2);
    const t = transactions[1]!;
    expect(t.label).toBe("internal_transfer");
    expect(t.toWallet).toBe("Metamask");
    const r = runLedger(transactions, { baseCurrency: "USD", method: "FIFO", pooling: "wallet" });
    expect(r.openLots[0]!.wallet).toBe("Metamask");
    expect(r.openLots[0]!.amount.toString()).toBe("0.998");
  });

  it("does not match outside the window, same wallet, or a larger deposit", () => {
    const { matches } = matchTransfers([
      tx("2024-01-01", { id: "o1", wallet: "A", sent: amt(1, "BTC") }),
      tx("2024-01-05", { id: "i1", wallet: "B", received: amt(1, "BTC") }),
      tx("2024-02-01", { id: "o2", wallet: "A", sent: amt(1, "BTC") }),
      tx("2024-02-01T01:00:00Z", { id: "i2", wallet: "A", received: amt(1, "BTC") }),
      tx("2024-03-01", { id: "o3", wallet: "A", sent: amt(1, "BTC") }),
      tx("2024-03-01T01:00:00Z", { id: "i3", wallet: "B", received: amt(1.5, "BTC") }),
    ]);
    expect(matches).toHaveLength(0);
  });

  it("prefers a deposit with the same tx hash", () => {
    const { matches } = matchTransfers([
      tx("2024-01-01T00:00:00Z", { id: "o", wallet: "A", sent: amt(1, "ETH"), txHash: "0xabc" }),
      tx("2024-01-01T00:01:00Z", { id: "x", wallet: "B", received: amt(1, "ETH") }),
      tx("2024-01-01T00:02:00Z", { id: "y", wallet: "C", received: amt(1, "ETH"), txHash: "0xabc" }),
    ]);
    expect(matches[0]!.depositId).toBe("y");
  });
});
