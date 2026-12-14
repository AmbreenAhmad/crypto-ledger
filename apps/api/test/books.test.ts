import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const examples = new URL("../../../examples/", import.meta.url);
const csv = (name: string) => readFileSync(new URL(name, examples), "utf8");

describe("Books API (app pages)", () => {
  it("serves the app and every page's assets", async () => {
    const app = buildApp();
    const home = await app.inject({ url: "/" });
    for (const page of ["Dashboard", "Wallet/Bank Connection", "Transactions", "Contacts", "Categories", "Reports", "Tax Engine",
      "Journal Entries", "Reconciliation", "Prices", "DeFi Positions", "Audit Trail", "Integrations", "Database", "Settings"])
      expect(home.body).toContain(`>${page}</a>`);
    expect((await app.inject({ url: "/app.js" })).headers["content-type"]).toContain("javascript");
    expect((await app.inject({ url: "/classic" })).body).toContain("Import and calculate");
  });

  it("imports, lists, categorises and saves to the data file", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cl-")), "books.json");
    const app = buildApp({ dataFile: file });
    const imp = await app.inject({ method: "POST", url: "/api/transactions/import", headers: { "content-type": "text/csv" }, payload: csv("transactions.csv") });
    expect(imp.json()).toEqual({ imported: 9, issues: [] });
    await app.inject({ method: "POST", url: "/api/prices/import", headers: { "content-type": "text/csv" }, payload: csv("prices.csv") });

    const state = (await app.inject({ url: "/api/state" })).json();
    expect(state.wallets.map((w: { name: string; accountId: string }) => `${w.accountId} ${w.name}`)).toEqual(["ACC-0001 Coinbase", "ACC-0002 Ledger"]);
    expect(state.leftToClose.toCategorise).toBe(9);

    const { rows } = (await app.inject({ url: "/api/transactions" })).json();
    expect(rows).toHaveLength(9);
    const buy = rows.find((r: { description: string }) => r.description === "Buy BTC");
    expect(buy).toMatchObject({ type: "buy", asset: "BTC", price: "40000", value: "4000", runningBalance: "0.1" });
    const xfer = rows.filter((r: { type: string }) => r.type.startsWith("transfer_"));
    expect(xfer).toHaveLength(2);

    const code = state.accounts.find((a: { name: string }) => a.name === "Staking Income").code;
    const staking = rows.find((r: { label: string }) => r.label === "staking");
    const bulk = await app.inject({ method: "POST", url: "/api/transactions/bulk", payload: { ids: [staking.id], action: "categorize", value: code } });
    expect(bulk.json()).toEqual({ changed: 1 });

    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.transactions).toHaveLength(9);
    expect(saved.transactions.find((t: { id: string }) => t.id === staking.id).category).toBe(code);
    expect(saved.audit.length).toBeGreaterThan(0);

    // A restart reads the same books back.
    const again = buildApp({ dataFile: file });
    const st2 = (await again.inject({ url: "/api/state" })).json();
    expect(st2.leftToClose.toCategorise).toBe(8);

    const dash = (await again.inject({ url: "/api/dashboard" })).json();
    expect(dash.tiles.realized).toBe("-81.82");
    expect(dash.tiles.connections).toBe(2);
    expect(dash.holdingsByAsset.map((h: { asset: string }) => h.asset)).toEqual(["BTC"]);
  });

  it("imports nothing from a file with a bad row", async () => {
    const app = buildApp();
    const bad = "Date,Wallet,Sent Amount,Sent Currency,Received Amount,Received Currency\n2024-01-01,A,,,1,BTC\nnot-a-date,A,,,1,BTC\n";
    const r = (await app.inject({ method: "POST", url: "/api/transactions/import", headers: { "content-type": "text/csv" }, payload: bad })).json();
    expect(r.imported).toBe(0);
    expect(r.issues[0].row).toBe(3);
    expect((await app.inject({ url: "/api/state" })).json().wallets).toHaveLength(0);
  });

  it("adds, edits and deletes wallets, transactions, contacts and accounts", async () => {
    const app = buildApp();
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Cold", type: "cold", network: "Bitcoin" } })).json();
    expect(w.accountId).toBe("ACC-0001");
    expect((await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "cold" } })).statusCode).toBe(409);

    const tx = await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-05-01T10:00:00Z", wallet: "Cold", received: { asset: "btc", amount: "0.5" }, value: "30000" } });
    expect(tx.statusCode).toBe(200);
    expect(tx.json().received.asset).toBe("BTC");
    const missing = await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-05-01", wallet: "Cold" } });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toContain("sent, received or fee");

    // Renaming a wallet moves its transactions with it.
    await app.inject({ method: "PUT", url: `/api/wallets/${w.id}`, payload: { name: "Trezor", type: "cold", network: "Bitcoin" } });
    const rows = (await app.inject({ url: "/api/transactions" })).json().rows;
    expect(rows[0].wallet).toBe("Trezor");

    const c = (await app.inject({ method: "POST", url: "/api/contacts", payload: { name: "Acme", email: "ap@acme.test" } })).json();
    expect(c.contactId).toBe("CON-0001");
    await app.inject({ method: "POST", url: "/api/transactions/bulk", payload: { ids: [rows[0].id], action: "contact", value: c.id } });
    expect((await app.inject({ method: "DELETE", url: `/api/contacts/${c.id}` })).statusCode).toBe(409);

    const a = (await app.inject({ method: "POST", url: "/api/accounts", payload: { code: "6500", name: "Bank Fees", group: "Expenses" } })).json();
    expect((await app.inject({ method: "POST", url: "/api/accounts", payload: { code: "6500", name: "Dup", group: "Expenses" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `/api/accounts/${a.id}` })).statusCode).toBe(200);

    // Deleting a wallet always deletes its transactions first, and both are in the audit trail.
    const del = await app.inject({ method: "DELETE", url: `/api/wallets/${w.id}` });
    expect(del.json()).toEqual({ deleted: true, transactionsDeleted: 1 });
    expect((await app.inject({ url: "/api/transactions" })).json().rows).toHaveLength(0);
    const audit = JSON.stringify((await app.inject({ url: "/api/backup" })).json().audit ?? []);
    expect(audit).toContain("Deleted 1 transactions of");
    expect(audit).toContain("Deleted connection");
  });

  it("loads sample data only into empty books", async () => {
    const app = buildApp();
    expect((await app.inject({ method: "POST", url: "/api/sample" })).json()).toEqual({ transactions: 9, prices: 5 });
    expect((await app.inject({ method: "POST", url: "/api/sample" })).statusCode).toBe(409);
  });
});
