import { describe, expect, it } from "vitest";
import { parseGenericCsv, parsePricesCsv } from "../src/index.js";

const csv = `Date,Wallet,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Value,Label,Description,TxHash
2024-01-01 10:00:00,Coinbase,"1,000",USD,0.5,eth,1.5,USD,,,Buy ETH,
2024-01-02,Coinbase,,,0.01,ETH,,,25,staking,Reward,
2024-01-03,Coinbase,,,,,,,,,empty,
2024-01-04,Coinbase,1,BTC,,,,,,bogus,,
`;

describe("parseGenericCsv", () => {
  it("parses legs, value and labels, reporting bad rows", () => {
    const r = parseGenericCsv(csv);
    expect(r.transactions).toHaveLength(2);
    const [buy, reward] = r.transactions;
    expect(buy!.sent!.amount.toString()).toBe("1000");
    expect(buy!.received!.asset).toBe("ETH");
    expect(buy!.fee!.amount.toString()).toBe("1.5");
    expect(buy!.timestamp.toISOString()).toBe("2024-01-01T10:00:00.000Z");
    expect(reward!.label).toBe("staking");
    expect(reward!.value!.toString()).toBe("25");
    expect(r.issues.map((i) => i.row)).toEqual([4, 5]);
  });

  it("uses the default wallet when the column is missing", () => {
    const r = parseGenericCsv("Date,Received Amount,Received Currency\n2024-01-01,1,BTC\n", { defaultWallet: "Ledger" });
    expect(r.transactions[0]!.wallet).toBe("Ledger");
  });
});

describe("parsePricesCsv", () => {
  it("loads prices for lookup", () => {
    const t = parsePricesCsv("Asset,Date,Price\nbtc,2024-01-01,42000\n");
    expect(t.get("BTC", new Date("2024-01-01T12:00:00Z"))!.toString()).toBe("42000");
  });
});
