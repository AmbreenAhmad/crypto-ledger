import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { verifyAudit } from "../src/store.js";

const sample = async (dataFile?: string) => {
  const app = buildApp({ dataFile });
  await app.inject({ method: "POST", url: "/api/sample" });
  return app;
};

describe("Reconciliation, Prices, Audit Trail, Database and Settings", () => {
  it("reconciles recorded balances and goes stale when the books change", async () => {
    const app = await sample();
    expect((await app.inject({ url: "/api/state" })).json().leftToClose.reconciliation.state).toBe("not_run");
    const rec = (body: object) => app.inject({ method: "POST", url: "/api/recon/balances", payload: body });
    expect((await rec({ asset: "btc", wallet: "Ledger", quantity: "0.0899", asOf: "2024-12-31", source: "Block explorer" })).statusCode).toBe(200);
    await rec({ asset: "USD", wallet: "Coinbase", quantity: "4200", asOf: "2024-12-31", source: "Exchange statement", evidence: "Dec statement" });
    // A balance before the transfer: the books held 0.1 BTC in Coinbase then.
    await rec({ asset: "BTC", wallet: "Coinbase", quantity: "0.1", asOf: "2024-02-01", source: "Exchange statement" });
    expect((await rec({ asset: "BTC", quantity: "1", asOf: "2999-01-01", source: "Other" })).statusCode).toBe(400);

    const run = (await app.inject({ method: "POST", url: "/api/recon/run", payload: {} })).json();
    const by = Object.fromEntries(run.results.map((r: { asset: string; wallet: string; status: string; diff: string }) => [`${r.asset}@${r.wallet}`, `${r.status} ${r.diff}`]));
    expect(by).toEqual({ "BTC@Coinbase": "MATCHED 0", "BTC@Ledger": "MATCHED 0", "USD@Coinbase": "DIFFERENCE 10" });
    let st = (await app.inject({ url: "/api/state" })).json().leftToClose.reconciliation;
    expect(st).toMatchObject({ state: "current", open: 1, total: 3 });

    // Cutoff: only balances at or before it.
    const early = (await app.inject({ method: "POST", url: "/api/recon/run", payload: { cutoff: "2024-06-30" } })).json();
    expect(early.results).toHaveLength(1);

    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-12-01T00:00:00Z", wallet: "Coinbase", sent: { asset: "USD", amount: "10" } } });
    st = (await app.inject({ url: "/api/state" })).json().leftToClose.reconciliation;
    expect(st.state).toBe("stale");
  });

  it("records, replaces and removes prices; lists tokens and missing prices", async () => {
    const app = await sample();
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-12-20T00:00:00Z", wallet: "Ledger", received: { asset: "SOL", amount: "3" } } });
    let d = (await app.inject({ url: "/api/prices" })).json();
    expect(d.tokens.find((t: { asset: string }) => t.asset === "SOL")).toMatchObject({ status: "none", needed: 1 });
    expect((await app.inject({ url: "/api/prices/missing.csv" })).body).toBe("Asset,Date,Price\nSOL,2024-12-20,\n");
    expect((await app.inject({ method: "POST", url: "/api/prices", payload: { asset: "sol", date: "2024-12-20", price: "190", source: "test" } })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/api/prices", payload: { asset: "SOL", date: "2024-12-20", price: "195", source: "test" } });
    d = (await app.inject({ url: "/api/prices" })).json();
    expect(d.tokens.find((t: { asset: string }) => t.asset === "SOL")).toMatchObject({ price: "195", needed: 0 });
    expect((await app.inject({ method: "POST", url: "/api/prices", payload: { asset: "USD", date: "2024-12-20", price: "1", source: "x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/api/prices?asset=SOL&date=2024-12-20" })).statusCode).toBe(200);
  });

  it("keeps a hash-chained audit trail and takes snapshots", async () => {
    const app = await sample();
    const snap = (await app.inject({ method: "POST", url: "/api/snapshots", payload: { label: "Year end" } })).json();
    expect(snap.hash).toMatch(/^[0-9a-f]{64}$/);
    const a = (await app.inject({ url: "/api/audit" })).json();
    expect(a.chain).toMatchObject({ firstBroken: -1, unhashed: 0 });
    expect(a.entries[0].action).toBe("snapshot");
    const tampered = [...a.entries].reverse();
    tampered[1] = { ...tampered[1], details: "changed" };
    expect(verifyAudit(tampered).firstBroken).toBe(1);
  });

  it("settings change the method and are validated", async () => {
    const app = await sample();
    const ok = await app.inject({ method: "PUT", url: "/api/settings", payload: { method: "HIFO", pooling: "wallet", taxYear: 2024, priceMatchDays: 0, priceStaleDays: 30, reconTolerance: "0" } });
    expect(ok.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/tax" })).json()).toMatchObject({ method: "HIFO", year: 2024 });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { method: "AVG" } })).statusCode).toBe(400);
  });

  it("backs up, restores (all or nothing), undoes and clears with a copy kept", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cl-")), "books.json");
    const app = await sample(file);
    const backup = (await app.inject({ url: "/api/backup" })).json();
    expect(backup.transactions).toHaveLength(9);

    const bad = { ...backup, transactions: [{ ...backup.transactions[0], date: "nope" }] };
    const r1 = await app.inject({ method: "POST", url: "/api/restore", payload: bad });
    expect(r1.statusCode).toBe(400);
    expect(r1.json().error).toContain("Nothing was restored");

    const smaller = { ...backup, transactions: backup.transactions.slice(0, 2) };
    expect((await app.inject({ method: "POST", url: "/api/restore", payload: smaller })).json().restored.transactions).toBe(2);
    expect((await app.inject({ url: "/api/database" })).json().canUndoRestore).toBe(true);
    expect((await app.inject({ method: "POST", url: "/api/restore/undo" })).json().restored.transactions).toBe(9);

    expect((await app.inject({ method: "POST", url: "/api/clear", payload: { confirm: "yes" } })).statusCode).toBe(400);
    const cl = (await app.inject({ method: "POST", url: "/api/clear", payload: { confirm: "CLEAR" } })).json();
    expect(existsSync(cl.copy)).toBe(true);
    const db = (await app.inject({ url: "/api/database" })).json();
    expect(db.tables.find((t: { table: string }) => t.table === "transactions").records).toBe(0);
    expect(db.log.map((l: { action: string }) => l.action)).toContain("clear");
    expect(JSON.parse(readFileSync(file, "utf8")).audit.length).toBeGreaterThan(5);
  });

  it("refuses to open a books file that fails its checks, and leaves it untouched", () => {
    const file = join(mkdtempSync(join(tmpdir(), "cl-")), "books.json");
    const broken = JSON.stringify({ version: 1, transactions: [{ id: "x" }] });
    writeFileSync(file, broken);
    expect(() => buildApp({ dataFile: file })).toThrow(/not valid/);
    expect(readFileSync(file, "utf8")).toBe(broken);
  });
});
