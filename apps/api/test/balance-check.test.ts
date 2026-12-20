import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { Fetch } from "../src/live.js";

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const PEPE = "0x4444444444444444444444444444444444444444";
const KEY = "ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678";
const ts = (iso: string) => String(Date.parse(iso) / 1000);
const hex = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
const contract = (i: number) => "0x5" + i.toString(16).padStart(39, "0");

/**
 * Etherscan (history: PEPE and 25 other tokens arrive) and a public Ethereum node (balances), faked.
 * The node says: 2 ETH, 400 PEPE, everything else 0.
 */
function fakeNet() {
  const rpcBatches: number[] = [];
  const asked = new Set<string>();
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url.host === "ethereum-rpc.publicnode.com") {
      const calls = JSON.parse(String(init?.body)) as { id: number; method: string; params: [{ to: string; data: string }] }[];
      rpcBatches.push(calls.length);
      return json(calls.map((c) => {
        if (c.method === "eth_getBalance") return { jsonrpc: "2.0", id: c.id, result: "0x1bc16d674ec80000" };
        const to = c.params[0].to.toLowerCase();
        asked.add(to);
        if (c.params[0].data === "0x313ce567") return { jsonrpc: "2.0", id: c.id, result: hex(18n) };
        return { jsonrpc: "2.0", id: c.id, result: hex(to === PEPE ? 400n * 10n ** 18n : 0n) };
      }));
    }
    const q = url.searchParams;
    if (url.host !== "api.etherscan.io") throw new Error("getaddrinfo ENOTFOUND");
    if (q.get("action") === "tokentx")
      return json({ status: "1", message: "OK", result: [
        { hash: "0xp1", timeStamp: ts("2024-06-01T10:00:00Z"), from: OTHER, to: ME, value: (1000n * 10n ** 18n).toString(), tokenSymbol: "PEPE", tokenDecimal: "18", contractAddress: PEPE },
        ...Array.from({ length: 25 }, (_, i) => ({ hash: `0xt${i}`, timeStamp: ts("2024-06-02T10:00:00Z"), from: OTHER, to: ME, value: "1", tokenSymbol: `TK${i}`, tokenDecimal: "18", contractAddress: contract(i) })),
      ] });
    return json({ status: "0", message: "No transactions found", result: [] });
  }) as Fetch;
  return { f, rpcBatches, asked };
}

describe("Balance check: blockchain against software", () => {
  it("shows both balances per token, which one is short, and where to look", async () => {
    const net = fakeNet();
    const app = buildApp({ fetch: net.f, keysFile: join(mkdtempSync(join(tmpdir(), "cl-bc-")), "keys.json"), pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const h = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(h.imported).toBe(26);

    const add = (p: object) => app.inject({ method: "POST", url: "/api/transactions", payload: { wallet: "MetaMask", ...p } });
    // ETH: sent 1 before anything came in (the buy is missing), then 1.5 in, and one 0.1 receipt added twice.
    await add({ date: "2024-01-01T00:00:00Z", sent: { asset: "ETH", amount: "1" }, txHash: "0xs1" });
    await add({ date: "2024-02-01T00:00:00Z", received: { asset: "ETH", amount: "1.5" }, txHash: "0xaa" });
    await add({ date: "2024-03-01T00:00:00Z", received: { asset: "ETH", amount: "0.1" }, txHash: "0xdup" });
    await add({ date: "2024-03-01T00:00:00Z", received: { asset: "ETH", amount: "0.1" }, txHash: "0xdup" });
    // A coin the app can't read on Ethereum.
    await add({ date: "2024-03-05T00:00:00Z", received: { asset: "DOGE", amount: "5" }, label: "airdrop" });

    const chk = await app.inject({ method: "POST", url: `/api/wallets/${w.id}/check` });
    expect(chk.statusCode).toBe(200);
    // The token contracts seen in history were read too, in batches small enough for a public node.
    expect(net.asked.has(PEPE)).toBe(true);
    expect(net.asked.has(contract(24))).toBe(true);
    expect(net.rpcBatches.length).toBeGreaterThan(1);
    expect(Math.max(...net.rpcBatches)).toBeLessThanOrEqual(40);

    const d = (await app.inject({ url: `/api/wallets/${w.id}/compare` })).json();
    const by = Object.fromEntries(d.tokens.map((t: { asset: string }) => [t.asset, t]));
    expect(by.ETH).toMatchObject({ blockchain: "2", software: "0.7", difference: "-1.3", gap: "1.3", verdict: "MISSING_IN", transactions: 4, duplicates: 1 });
    expect(by.ETH.firstNegative).toMatchObject({ date: "2024-01-01T00:00:00.000Z", txHash: "0xs1", balance: "-1" });
    expect(by.PEPE).toMatchObject({ blockchain: "400", software: "1000", difference: "600", verdict: "MISSING_OUT", firstNegative: null });
    expect(by.DOGE).toMatchObject({ blockchain: null, software: "5", verdict: "NOT_READ" });
    // 1 smallest unit (0.000000000000000001) is inside the match tolerance (Settings).
    expect(by.TK0).toMatchObject({ blockchain: "0", software: "0.000000000000000001", verdict: "MATCHED" });
    expect(d.summary).toEqual({ matched: 25, different: 2, notRead: 1 });
    expect(d.source).toContain("26 from imported history");
    expect(d.canImportHistory).toBe(true);
    expect(d.range).toMatchObject({ transactions: 31, first: "2024-01-01T00:00:00.000Z" });
    // The final ETH balance, to compare with Etherscan's Overview, with a link to the address there.
    expect(d.final).toMatchObject({ coin: "ETH", software: "0.7", blockchain: "2", difference: "-1.3", matches: false });
    expect(d.final.explorer).toEqual({ name: "Etherscan", url: `https://etherscan.io/address/${ME}` });
    const first = (await app.inject({ url: "/api/balance-check" })).json();
    expect(first.wallets[0].final).toMatchObject({ coin: "ETH", software: "0.7", blockchain: "2" });

    // Once the missing 1.3 ETH arrives in the books, ETH matches.
    await add({ date: "2023-12-01T00:00:00Z", received: { asset: "ETH", amount: "1.3" }, txHash: "0xbuy" });
    const again = (await app.inject({ url: `/api/wallets/${w.id}/compare` })).json();
    const eth = again.tokens.find((t: { asset: string }) => t.asset === "ETH");
    expect(again.final).toMatchObject({ software: "2", blockchain: "2", matches: true });
    expect(eth).toMatchObject({ software: "2", difference: "0", verdict: "MATCHED" });
    expect(eth.firstNegative).toBeNull();

    // The Dashboard's summary of every wallet agrees with the wallet's own Balance check.
    const all = (await app.inject({ url: "/api/balance-check" })).json();
    expect(all.wallets).toHaveLength(1);
    expect(all.wallets[0]).toMatchObject({ id: w.id, name: "MetaMask", readable: { ok: true }, summary: again.summary });
    expect(all.totals).toMatchObject({ matched: again.summary.matched, different: again.summary.different, notRead: 1, checked: 1, checkable: 1 });
  });

  it("works before anything is read, and for unknown wallets says not found", async () => {
    const app = buildApp({ fetch: fakeNet().f });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Cold", network: "Bitcoin" } })).json();
    const d = (await app.inject({ url: `/api/wallets/${w.id}/compare` })).json();
    expect(d).toMatchObject({ readAt: null, tokens: [], canImportHistory: false, readable: { ok: false } });
    expect((await app.inject({ url: "/api/wallets/nope/compare" })).statusCode).toBe(404);
    const all = (await app.inject({ url: "/api/balance-check" })).json();
    expect(all.totals).toEqual({ matched: 0, different: 0, notRead: 0, checked: 0, checkable: 0 });
  });
});
