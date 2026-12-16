import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const load = async () => {
  const app = buildApp();
  await app.inject({ method: "POST", url: "/api/sample" });
  return app;
};
const get = async (app: Awaited<ReturnType<typeof load>>, url: string) => {
  const r = await app.inject({ url });
  expect(r.statusCode, url).toBe(200);
  return r.json();
};

describe("Reports, Tax Engine and Journal pages", () => {
  it("Balance Report: ending = opening + flows, and it agrees with the ledger", async () => {
    const app = await load();
    const d = await get(app, "/api/reports/balance?to=2024-12-31");
    const btc = d.rows.find((r: { asset: string }) => r.asset === "BTC");
    expect(btc).toMatchObject({ inflows: "0.12", outflows: "0.01", transferIn: "0.0999", transferOut: "0.1", ending: "0.1099", variance: "0", marketValue: "10220.7" });
    expect(d.tiles.reconciled).toBe(true);
    // Opening balances come from before the From date.
    const later = await get(app, "/api/reports/balance?from=2024-06-01&to=2024-12-31");
    expect(later.rows.find((r: { asset: string }) => r.asset === "BTC").opening).toBe("0.0999");
    expect(later.tiles.beforePeriod).toBe(6);
    const ledger = await get(app, "/api/reports/balance?scope=wallet:Ledger");
    expect(ledger.rows.map((r: { asset: string; ending: string }) => `${r.asset} ${r.ending}`)).toEqual(["BTC 0.0899"]);
  });

  it("Balance Sheet balances; P&L net income equals retained earnings", async () => {
    const app = await load();
    const bs = await get(app, "/api/reports/balance-sheet");
    expect(bs.check).toEqual({ balanced: true, difference: "0" });
    expect(bs.assets).toMatchObject({ cryptoCost: "4913.98", cash: "4210", total: "9123.98" });
    expect(bs.equity).toMatchObject({ contributions: "10000", retained: "-876.02" });
    const pnl = await get(app, "/api/reports/pnl");
    expect(pnl).toMatchObject({ totalIncome: "62", totalExpenses: "856.2", otherIncome: "450.18", otherExpenses: "532", netIncome: "-876.02" });
  });

  it("Trial balance and journal report are balanced; CSV exports work", async () => {
    const app = await load();
    const tb = await get(app, "/api/reports/trial");
    expect(tb.totals).toEqual({ debit: "25051.18", credit: "25051.18", balanced: true });
    expect(tb.ledger.find((a: { account: string }) => a.account === "1000 Cash").balance).toBe("4210");
    const jr = await get(app, "/api/reports/journal?from=2024-03-01&to=2024-03-31");
    expect(jr.entries).toHaveLength(1);
    expect(jr.entries[0]).toMatchObject({ kind: "transfer", ref: "0xaaa" });
    const csv = await app.inject({ url: "/api/reports/balance?format=csv" });
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.split("\n")[0]).toBe("Token,Opening,Inflows,Outflows,Transfer In,Transfer Out,Fees,Ending Balance,Ledger,Variance,Price,Market Value");
    expect((await app.inject({ url: "/api/reports/nope" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/reports/balance?from=2025-01-01&to=2024-01-01" })).statusCode).toBe(400);
  });

  it("Categorized Transactions groups by category and contact", async () => {
    const app = await load();
    const rows = (await get(app, "/api/transactions")).rows;
    const staking = rows.find((r: { label: string }) => r.label === "staking");
    await app.inject({ method: "POST", url: "/api/transactions/bulk", payload: { ids: [staking.id], action: "categorize", value: "4300" } });
    const d = await get(app, "/api/reports/categories");
    expect(d.tiles).toMatchObject({ categorized: 1, categories: 1, value: "62" });
    expect(d.byCategory[0]).toMatchObject({ name: "4300 Staking Income", transactions: 1 });
    const pnl = await get(app, "/api/reports/pnl");
    expect(pnl.activity).toHaveLength(1);
  });

  it("Tax Engine: methods, tabs and CSVs", async () => {
    const app = await load();
    const fifo = await get(app, "/api/tax");
    expect(fifo).toMatchObject({ method: "FIFO", year: 2024 });
    expect(fifo.summary).toMatchObject({ proceeds: "3401.2", costBasis: "3483.02", net: "-81.82" });
    expect(fifo.disposals).toHaveLength(5);
    expect(fifo.openLots.map((l: { asset: string; remaining: string }) => `${l.asset} ${l.remaining}`)).toEqual(["BTC 0.0899", "BTC 0.02"]);
    const hifo = await get(app, "/api/tax?method=HIFO");
    expect(hifo.summary.months[5].disposals).toBe(2); // HIFO takes the dearer staking lot first in June
    const csv = await app.inject({ url: "/api/tax?csv=disposals" });
    expect(csv.body).toContain("0.5 ETH,2024-02-10,2024-06-20,1300.00,1507.50,-207.50,short,131,Coinbase,");
  });

  it("Journal page totals and groups by account", async () => {
    const app = await load();
    const j = await get(app, "/api/journal");
    expect(j).toMatchObject({ count: 8, debit: "25051.18", credit: "25051.18", balanced: true, accounts: 7 });
    expect(j.byAccount.map((a: { account: string }) => a.account)[0]).toBe("1000 Cash");
  });
});

describe("Raw Data and Processed Data reports", () => {
  it("Raw Data lists every saved transaction unchanged; Processed Data adds the engine's work", async () => {
    const app = await load();
    const all = (await get(app, "/api/transactions")).rows;
    const raw = await get(app, "/api/reports/raw-data?to=2099-12-31");
    expect(raw.rows).toHaveLength(all.length);
    expect(raw.tiles.transactions).toBe(all.length);
    const r0 = raw.rows.find((x: { txHash: string | null }) => x.txHash === "0xaaa");
    expect(r0).toBeTruthy();
    expect(r0).not.toHaveProperty("type");
    expect(r0).not.toHaveProperty("price");

    const proc = await get(app, "/api/reports/processed-data?to=2099-12-31");
    expect(proc.rows.map((x: { id: string }) => x.id)).toEqual(raw.rows.map((x: { id: string }) => x.id));
    const p0 = proc.rows.find((x: { id: string }) => x.id === r0.id);
    expect(p0.type).toMatch(/^transfer_/);
    // Gains on the rows add up to the P&L's realized gains minus losses.
    const pnl = await get(app, "/api/reports/pnl?to=2099-12-31");
    expect(proc.tiles.gain).toBe(String(Number(pnl.otherIncome) - Number(pnl.otherExpenses)));
    expect(proc.rows.some((x: { costBasis: string | null }) => x.costBasis)).toBe(true);

    // Filters: wallet and date range.
    const ledger = await get(app, "/api/reports/raw-data?scope=wallet:Ledger&to=2099-12-31");
    expect(ledger.rows.every((x: { wallet: string }) => x.wallet === "Ledger")).toBe(true);
    expect(ledger.rows.length).toBeGreaterThan(0);
    const march = await get(app, "/api/reports/processed-data?from=2024-03-01&to=2024-03-31");
    expect(march.rows.every((x: { date: string }) => x.date.startsWith("2024-03"))).toBe(true);

    for (const [name, head] of [["raw-data", "Date,Wallet,Source,Import batch,Transaction hash"], ["processed-data", "Date,Wallet,Type,Category,Contact"]]) {
      const csv = await app.inject({ url: `/api/reports/${name}?format=csv` });
      expect(csv.headers["content-type"]).toContain("text/csv");
      expect(csv.body.startsWith(head)).toBe(true);
    }
  });
});

describe("Raw and Processed Data filters", () => {
  it("filters by wallet and by token, alone or together", async () => {
    const app = await load();
    const all = await get(app, "/api/reports/raw-data?to=2099-12-31");
    expect(all.choices.wallets).toEqual(expect.arrayContaining(["Coinbase", "Ledger"]));
    expect(all.choices.tokens).toEqual(expect.arrayContaining(["BTC", "ETH"]));
    const eth = await get(app, "/api/reports/raw-data?token=eth&to=2099-12-31");
    expect(eth.token).toBe("ETH");
    expect(eth.rows.length).toBeGreaterThan(0);
    for (const x of eth.rows) expect([x.sent?.asset, x.received?.asset, x.fee?.asset]).toContain("ETH");
    const both = await get(app, "/api/reports/processed-data?wallet=Ledger&token=BTC&to=2099-12-31");
    expect(both.rows.length).toBeGreaterThan(0);
    expect(both.rows.every((x: { wallet: string }) => x.wallet === "Ledger")).toBe(true);
    expect(both.scope).toBe("Ledger · BTC only");
    const none = await get(app, "/api/reports/raw-data?wallet=Ledger&token=ETH&to=2099-12-31");
    expect(none.rows).toHaveLength(0);
    const csv = await app.inject({ url: "/api/reports/raw-data?format=csv&wallet=Ledger&to=2099-12-31" });
    expect(csv.body.trim().split("\n").slice(1).every((l) => l.split(",")[1] === "Ledger")).toBe(true);
  });
});

describe("Processed Data running balance with a token picked", () => {
  it("shows the picked token's balance, not the row's main asset", async () => {
    const app = await load();
    const d = await get(app, "/api/reports/processed-data?wallet=Coinbase&token=ETH&to=2099-12-31");
    expect(d.rows.map((x: { runningBalance: string; balanceAsset: string }) => `${x.runningBalance} ${x.balanceAsset}`)).toEqual(["1 ETH", "1.02 ETH", "0.52 ETH", "0 ETH"]);
  });
});
