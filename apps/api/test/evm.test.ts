import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { Fetch } from "../src/live.js";

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const ROUTER = "0x3333333333333333333333333333333333333333";
const KEY = "proapi_testkey123";
const a = (hash: string) => ({ hash });

/** Blockscout, faked: two pages of transactions, one page of token transfers. */
function fakeBlockscout() {
  const urls: string[] = [];
  const f = (async (input: string | URL) => {
    const url = new URL(String(input));
    urls.push(url.toString());
    if (url.searchParams.get("apikey") !== KEY) return new Response("{}", { status: 401 });
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url.pathname === `/1/api/v2/addresses/${ME}/transactions`) {
      if (!url.searchParams.get("block_number"))
        return json({
          items: [
            // Received 1.5 ETH.
            { hash: "0xaa", timestamp: "2024-02-01T10:00:00Z", from: a(OTHER), to: a(ME), value: "1500000000000000000", fee: { value: "21000000000000" }, status: "ok", method: null },
            // Swap: sent 0.5 ETH to a router, got USDC back (token transfer below), paid a fee.
            { hash: "0xbb", timestamp: "2024-03-01T10:00:00Z", from: a(ME), to: a(ROUTER), value: "500000000000000000", fee: { value: "1000000000000000" }, status: "ok", method: "swapExactETHForTokens" },
          ],
          next_page_params: { block_number: 100, index: 0 },
        });
      return json({
        items: [
          // A failed transaction: only the fee was spent.
          { hash: "0xcc", timestamp: "2024-04-01T10:00:00Z", from: a(ME), to: a(ROUTER), value: "100000000000000000", fee: { value: "2000000000000000" }, status: "error", method: "swap" },
        ],
        next_page_params: null,
      });
    }
    if (url.pathname === `/1/api/v2/addresses/${ME}/token-transfers`)
      return json({
        items: [
          { transaction_hash: "0xbb", timestamp: "2024-03-01T10:00:00Z", from: a(ROUTER), to: a(ME), total: { value: "1600000000", decimals: "6" }, token: { symbol: "USDC", decimals: "6", type: "ERC-20" }, log_index: 1 },
          // Spam token with a web address for a name: left out.
          { transaction_hash: "0xdd", timestamp: "2024-03-02T10:00:00Z", from: a(OTHER), to: a(ME), total: { value: "1000", decimals: "0" }, token: { symbol: "visit-claim.xyz for $$$", decimals: "0", type: "ERC-20" }, log_index: 0 },
          // An NFT: left out.
          { transaction_hash: "0xee", timestamp: "2024-03-03T10:00:00Z", from: a(OTHER), to: a(ME), total: { token_id: "7" }, token: { symbol: "PUNK", decimals: null, type: "ERC-721" }, log_index: 0 },
        ],
        next_page_params: null,
      });
    return new Response("{}", { status: 404 });
  }) as Fetch;
  return { f, urls };
}

describe("EVM transaction history (Blockscout)", () => {
  it("needs a key, imports native and token activity once, and skips spam and NFTs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cl-evm-"));
    const keysFile = join(dir, "keys.json");
    const net = fakeBlockscout();
    const app = buildApp({ fetch: net.f, keysFile, pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();

    const noKey = await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` });
    expect(noKey.statusCode).toBe(400);
    expect(noKey.json().error).toContain("Blockscout API key");

    expect((await app.inject({ method: "PUT", url: "/api/keys", payload: { blockscout: "bad key!" } })).statusCode).toBe(400);
    const saved = (await app.inject({ method: "PUT", url: "/api/keys", payload: { blockscout: KEY } })).json();
    expect(saved.blockscout).toEqual({ set: true, ends: "y123" });
    // The key is kept out of the books and out of backups.
    expect(JSON.parse(readFileSync(keysFile, "utf8")).keys.blockscout).toBe(KEY);
    expect((await app.inject({ url: "/api/backup" })).body).not.toContain(KEY);

    const r = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(r).toMatchObject({ imported: 3, alreadyThere: 0, read: { transactions: 3, tokenTransfers: 3 }, truncated: false, skippedTokens: 1 });
    // Paging followed next_page_params.
    expect(net.urls.some((u) => u.includes("block_number=100"))).toBe(true);

    const tx = (await app.inject({ url: "/api/transactions" })).json().rows;
    const by = Object.fromEntries(tx.map((t: { txHash: string }) => [t.txHash, t]));
    expect(by["0xaa"]).toMatchObject({ wallet: "MetaMask" });
    const stored = (await app.inject({ url: "/api/backup" })).json().transactions;
    const s = Object.fromEntries(stored.map((t: { txHash: string }) => [t.txHash, t]));
    expect(s["0xaa"]).toMatchObject({ received: { asset: "ETH", amount: "1.5" }, source: "chain" });
    expect(s["0xaa"].fee).toBeUndefined(); // someone else paid the fee
    expect(s["0xbb"]).toMatchObject({ sent: { asset: "ETH", amount: "0.5" }, received: { asset: "USDC", amount: "1600" }, fee: { asset: "ETH", amount: "0.001" }, description: "On-chain: swapExactETHForTokens" });
    expect(s["0xcc"]).toMatchObject({ fee: { asset: "ETH", amount: "0.002" }, description: "Failed transaction (fee only)" });
    expect(s["0xcc"].sent).toBeUndefined();

    // Running it again adds nothing.
    const again = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(again).toMatchObject({ imported: 0, alreadyThere: 3 });
  });

  it("refuses wallets that aren't EVM and reports a refused key", async () => {
    const app = buildApp({ fetch: fakeBlockscout().f, pause: 0 });
    const btc = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Cold", network: "Bitcoin", address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq" } })).json();
    expect((await app.inject({ method: "POST", url: `/api/wallets/${btc.id}/history` })).json().error).toContain("EVM networks");
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { blockscout: "proapi_wrongkey" } });
    const r = await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` });
    expect(r.json().error).toBe("Blockscout refused the API key. Check it in Settings → API keys.");
    expect((await app.inject({ url: "/api/transactions" })).json().rows).toHaveLength(0);
  });
});

describe("Wallet addresses typed into the Name box", () => {
  it("uses the name as the address, fixes saved wallets at start, and spots a transaction hash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cl-addr-"));
    const dataFile = join(dir, "books.json");
    const app = buildApp({ dataFile });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: ME, network: "Ethereum" } })).json();
    expect(w.address).toBe(ME);
    // An ordinary name is left alone.
    expect((await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Ledger", network: "Ethereum" } })).json().address).toBe("");
    const hash = "0x" + "ab".repeat(32);
    const h = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Typo", network: "Ethereum", address: hash } })).json();
    const bal = (await app.inject({ url: "/api/wallets/balances" })).json();
    expect(bal.readable[w.id]).toEqual({ ok: true });
    expect(bal.readable[h.id].why).toContain("transaction hash");

    // A books file from before this fix (address empty, address in the name) is repaired on start.
    const books = JSON.parse(readFileSync(dataFile, "utf8"));
    books.wallets[0].address = "";
    (await import("node:fs")).writeFileSync(dataFile, JSON.stringify(books));
    const again = buildApp({ dataFile });
    const ws = (await again.inject({ url: "/api/state" })).json().wallets;
    expect(ws.find((x: { name: string }) => x.name === ME).address).toBe(ME);
  });
});
