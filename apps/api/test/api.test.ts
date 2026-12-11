import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const examples = new URL("../../../examples/", import.meta.url);

describe("API", () => {
  it("imports CSV and returns a summary and CSV reports", async () => {
    const app = buildApp();
    const imp = await app.inject({
      method: "POST",
      url: "/transactions/import",
      headers: { "content-type": "text/csv" },
      payload: readFileSync(new URL("transactions.csv", examples), "utf8"),
    });
    expect(imp.json()).toMatchObject({ imported: 9, issues: [] });
    await app.inject({
      method: "POST",
      url: "/prices/import",
      headers: { "content-type": "text/csv" },
      payload: readFileSync(new URL("prices.csv", examples), "utf8"),
    });
    const sum = await app.inject({ url: "/reports/summary?method=FIFO&to=2024-12-31" });
    expect(sum.statusCode).toBe(200);
    const body = sum.json();
    expect(body.realized.total).toBe("-81.82");
    expect(body.income).toBe("62");
    expect(body.warnings).toEqual([]);

    const journal = await app.inject({ url: "/reports/journal.csv" });
    expect(journal.headers["content-type"]).toContain("text/csv");
    expect(journal.body.split("\n")[0]).toBe("Date,Entry,Kind,Account,Debit,Credit,Asset,Quantity,Memo");

    const home = await app.inject({ url: "/" });
    expect(home.headers["content-type"]).toContain("text/html");
    expect(home.body).toContain("Crypto Ledger");

    const wallets = await app.inject({ url: "/reports/wallets?to=2024-12-31" });
    const ws = wallets.json().wallets;
    expect(ws.map((w: { wallet: string }) => w.wallet)).toEqual(["Coinbase", "Ledger"]);
    expect(ws[1].holdings[0].amount).toBe("0.0899");
    const page = await app.inject({ url: "/wallets" });
    expect(page.body).toContain("Your <span>wallets</span>");
    expect((await app.inject({ url: "/theme.css" })).headers["content-type"]).toContain("text/css");

    const bad = await app.inject({ url: "/reports/summary?method=AVG" });
    expect(bad.statusCode).toBe(400);
  });
});
