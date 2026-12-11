import { describe, expect, it } from "vitest";
import {
  ACCOUNTS,
  d,
  PriceTable,
  holdings,
  incomeReport,
  realizedGains,
  rollforward,
  runLedger,
  trialBalance,
  type CostBasisMethod,
} from "../src/index.js";
import { amt, expectBalanced, tx } from "./helpers.js";

const cfg = (method: CostBasisMethod = "FIFO", pooling: "wallet" | "universal" = "wallet") => ({
  baseCurrency: "USD",
  method,
  pooling,
});

// Three BTC buys at 10k, 30k, 20k, then sell 1.5 BTC for 45k.
const lotsScenario = [
  tx("2023-01-01", { sent: amt(10000, "USD"), received: amt(1, "BTC") }),
  tx("2023-02-01", { sent: amt(30000, "USD"), received: amt(1, "BTC") }),
  tx("2023-03-01", { sent: amt(20000, "USD"), received: amt(1, "BTC") }),
  tx("2024-06-01", { sent: amt(1.5, "BTC"), received: amt(45000, "USD") }),
];

describe("cost basis methods", () => {
  it.each([
    ["FIFO", "25000", "20000"], // 1 @10k + 0.5 @30k
    ["LIFO", "35000", "10000"], // 1 @20k + 0.5 @30k
    ["HIFO", "40000", "5000"], // 1 @30k + 0.5 @20k
  ] as const)("%s cost basis", (method, cost, gain) => {
    const r = runLedger(lotsScenario, cfg(method));
    const g = realizedGains(r);
    expect(g.shortTerm.costBasis.plus(g.longTerm.costBasis).toString()).toBe(cost);
    expect(g.total.toString()).toBe(gain);
    expectBalanced(r);
  });

  it("classifies holding period as long-term after 365 days", () => {
    const r = runLedger(lotsScenario, cfg("FIFO"));
    expect(r.disposals.every((x) => x.term === "long")).toBe(true);
    const short = runLedger(
      [
        tx("2024-01-01", { sent: amt(100, "USD"), received: amt(1, "ETH") }),
        tx("2024-12-31", { sent: amt(1, "ETH"), received: amt(200, "USD") }),
      ],
      cfg(),
    );
    expect(short.disposals[0]!.term).toBe("short");
  });

  it("keeps remaining lots with correct cost", () => {
    const r = runLedger(lotsScenario, cfg("FIFO"));
    const h = holdings(r);
    expect(h).toHaveLength(1);
    expect(h[0]!.amount.toString()).toBe("1.5");
    expect(h[0]!.costBasis.toString()).toBe("35000"); // 0.5 @30k + 1 @20k
  });
});

describe("fees", () => {
  it("capitalizes buy fees into cost basis and deducts sell fees from proceeds", () => {
    const r = runLedger(
      [
        tx("2024-01-01", { sent: amt(1000, "USD"), received: amt(1, "ETH"), fee: amt(10, "USD") }),
        tx("2024-02-01", { sent: amt(1, "ETH"), received: amt(1500, "USD"), fee: amt(15, "USD") }),
      ],
      cfg(),
    );
    const d0 = r.disposals[0]!;
    expect(d0.costBasis.toString()).toBe("1010");
    expect(d0.proceeds.toString()).toBe("1485");
    expect(d0.gain.toString()).toBe("475");
    expectBalanced(r);
  });

  it("treats a crypto fee as a disposal of the fee asset", () => {
    const r = runLedger(
      [
        tx("2024-01-01", { sent: amt(1000, "USD"), received: amt(1, "ETH") }),
        // ETH at 2000 implied by the sell; fee of 0.01 ETH = $20.
        tx("2024-02-01", { sent: amt(0.5, "ETH"), received: amt(1000, "USD"), fee: amt(0.01, "ETH") }),
      ],
      cfg(),
    );
    expect(r.disposals).toHaveLength(2);
    const fee = r.disposals.find((x) => x.amount.eq(0.01))!;
    expect(fee.proceeds.toString()).toBe("20");
    expect(fee.costBasis.toString()).toBe("10");
    const main = r.disposals.find((x) => x.amount.eq(0.5))!;
    expect(main.proceeds.toString()).toBe("980");
    expect(holdings(r)[0]!.amount.toString()).toBe("0.49");
    expectBalanced(r);
  });

  it("handles a fee taken from the asset just bought", () => {
    const r = runLedger(
      [tx("2024-01-01", { sent: amt(1000, "USD"), received: amt(1, "BNB"), fee: amt(0.001, "BNB") })],
      cfg(),
    );
    expect(r.warnings.filter((w) => w.code === "MISSING_BASIS")).toHaveLength(0);
    expect(holdings(r)[0]!.amount.toString()).toBe("0.999");
    expectBalanced(r);
  });
});

describe("crypto-to-crypto trades and pricing", () => {
  it("values a trade from the price table and sets basis of the received asset", () => {
    const prices = new PriceTable().set("ETH", new Date("2024-03-01"), 3000);
    const r = runLedger(
      [
        tx("2024-01-01", { sent: amt(20000, "USD"), received: amt(1, "BTC") }),
        tx("2024-03-01T12:00:00Z", { sent: amt(0.5, "BTC"), received: amt(10, "ETH") }),
      ],
      cfg(),
      prices.lookup,
    );
    expect(r.disposals[0]!.proceeds.toString()).toBe("30000");
    expect(r.disposals[0]!.gain.toString()).toBe("20000");
    const eth = holdings(r).find((h) => h.asset === "ETH")!;
    expect(eth.costBasis.toString()).toBe("30000");
    expectBalanced(r);
  });

  it("warns when a price is missing", () => {
    const r = runLedger([tx("2024-01-01", { received: amt(5, "XYZ") })], cfg());
    expect(r.warnings.map((w) => w.code)).toContain("MISSING_PRICE");
  });

  it("warns and assumes zero basis when selling more than held", () => {
    const r = runLedger([tx("2024-01-01", { sent: amt(1, "SOL"), received: amt(100, "USD") })], cfg());
    expect(r.disposals[0]!.missingBasis).toBe(true);
    expect(r.disposals[0]!.gain.toString()).toBe("100");
    expect(r.warnings.map((w) => w.code)).toContain("MISSING_BASIS");
    expectBalanced(r);
  });
});

describe("income, transfers, gifts", () => {
  it("records staking income at market value and uses it as basis", () => {
    const r = runLedger(
      [
        tx("2024-01-01", { received: amt(2, "ETH"), value: d(4000), label: "staking" }),
        tx("2024-05-01", { sent: amt(2, "ETH"), received: amt(6000, "USD") }),
      ],
      cfg(),
    );
    const inc = incomeReport(r);
    expect(inc.total.toString()).toBe("4000");
    expect(realizedGains(r).total.toString()).toBe("2000");
    const tb = trialBalance(r.journal, {}, true);
    expect(tb.find((x) => x.account === ACCOUNTS.income)!.balance.toString()).toBe("-4000");
    expectBalanced(r);
  });

  it("moves lots between wallets on transfer without realizing gains", () => {
    const prices = new PriceTable().set("BTC", new Date("2024-02-01"), 40000);
    const r = runLedger(
      [
        tx("2024-01-01", { wallet: "Exchange", sent: amt(30000, "USD"), received: amt(1, "BTC") }),
        tx("2024-02-01", { wallet: "Exchange", sent: amt(1, "BTC"), received: amt(0.999, "BTC"), toWallet: "Ledger" }),
      ],
      cfg(),
      prices.lookup,
    );
    // Only the 0.001 BTC network fee is a disposal.
    expect(r.disposals).toHaveLength(1);
    expect(r.disposals[0]!.amount.toString()).toBe("0.001");
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.wallet).toBe("Ledger");
    expect(r.openLots[0]!.acquiredAt.toISOString().slice(0, 10)).toBe("2024-01-01");
    expect(r.openLots[0]!.costBasis.toString()).toBe("29970");
    expectBalanced(r);
  });

  it("removes gifted assets at cost without a gain", () => {
    const r = runLedger(
      [
        tx("2024-01-01", { sent: amt(1000, "USD"), received: amt(1, "ETH") }),
        tx("2024-02-01", { sent: amt(0.25, "ETH"), label: "gift_out" }),
      ],
      cfg(),
    );
    expect(r.disposals).toHaveLength(0);
    const tb = trialBalance(r.journal, {}, true);
    expect(tb.find((x) => x.account === ACCOUNTS.lostGifted)!.balance.toString()).toBe("250");
    expectBalanced(r);
  });
});

describe("subledger integrity", () => {
  it("rollforward closing cost equals open lots cost", () => {
    const r = runLedger(lotsScenario, cfg("HIFO"));
    const rf = rollforward(r.journal, { from: new Date("2024-01-01"), to: new Date("2024-12-31") });
    expect(rf).toHaveLength(1);
    const row = rf[0]!;
    expect(row.openingQty.toString()).toBe("3");
    expect(row.openingCost.toString()).toBe("60000");
    expect(row.outQty.toString()).toBe("1.5");
    expect(row.closingQty.toString()).toBe("1.5");
    expect(row.closingCost.toString()).toBe(holdings(r)[0]!.costBasis.toString());
  });

  it("trial balance sums to zero", () => {
    const r = runLedger(lotsScenario, cfg("FIFO", "universal"));
    const tb = trialBalance(r.journal);
    expect(tb.reduce((s, x) => s.plus(x.balance), tb[0]!.balance.minus(tb[0]!.balance)).toString()).toBe("0");
  });
});

import { walletSummary } from "../src/index.js";
describe("walletSummary", () => {
  it("splits holdings, gains and transaction counts by wallet", () => {
    const prices = new PriceTable().set("BTC", new Date("2024-12-31"), 50000);
    const txs = [
      tx("2024-01-01", { wallet: "Exchange", sent: amt(20000, "USD"), received: amt(1, "BTC") }),
      tx("2024-02-01", { wallet: "Exchange", sent: amt(0.4, "BTC"), received: amt(0.4, "BTC"), toWallet: "Ledger" }),
      tx("2024-03-01", { wallet: "Exchange", sent: amt(0.1, "BTC"), received: amt(3000, "USD") }),
    ];
    const r = runLedger(txs, cfg(), prices.lookup);
    const ws = walletSummary(r, txs, prices.lookup, new Date("2024-12-31"));
    const ex = ws.find((w) => w.wallet === "Exchange")!;
    const led = ws.find((w) => w.wallet === "Ledger")!;
    expect(ex.transactions).toBe(3);
    expect(led.transactions).toBe(1);
    expect(ex.holdings[0]!.amount.toString()).toBe("0.5");
    expect(led.holdings[0]!.amount.toString()).toBe("0.4");
    expect(led.costBasis.toString()).toBe("8000");
    expect(led.unrealizedGain!.toString()).toBe("12000");
    expect(ex.realizedGain.toString()).toBe("1000");
  });
});
