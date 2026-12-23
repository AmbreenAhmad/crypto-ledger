import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { Fetch } from "../src/live.js";

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const ROUTER = "0x3333333333333333333333333333333333333333";
const KEY = "ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"; // Circle's USDC on Ethereum
const ts = (iso: string) => String(Date.parse(iso) / 1000);

/** Etherscan API V2, faked: coin transactions (two pages), internal transfers, token transfers. */
function fakeEtherscan(opts: { pageSize?: number; chainRefused?: number } = {}) {
  const urls: string[] = [];
  const f = (async (input: string | URL) => {
    const url = new URL(String(input));
    urls.push(url.toString());
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const q = url.searchParams;
    if (url.origin + url.pathname !== "https://api.etherscan.io/v2/api") return new Response("{}", { status: 404 });
    if (q.get("apikey") !== KEY) return json({ status: "0", message: "NOTOK", result: "Invalid API Key" });
    if (Number(q.get("chainid")) === opts.chainRefused)
      return json({ status: "0", message: "NOTOK", result: "Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage." });
    if (q.get("module") === "block") return json({ status: "1", message: "OK", result: q.get("timestamp") });
    expect(q.get("address")).toBe(ME);
    const page = Number(q.get("page"));
    const none = () => json({ status: "0", message: "No transactions found", result: [] });
    const inBlocks = (t: { timeStamp: string }) => Number(t.timeStamp) >= Number(q.get("startblock")) && Number(t.timeStamp) <= Number(q.get("endblock"));
    const ok = (result: { timeStamp: string }[]) => (result.some(inBlocks) ? json({ status: "1", message: "OK", result: result.filter(inBlocks) }) : none());
    if (q.get("action") === "txlist") {
      const all = [
        // Received 1.5 ETH (someone else paid the fee).
        { hash: "0xaa", timeStamp: ts("2024-02-01T10:00:00Z"), from: OTHER, to: ME, value: "1500000000000000000", gasUsed: "21000", gasPrice: "1000000000", isError: "0", functionName: "" },
        // Swap: sent 0.5 ETH to a router, got USDC back; fee 100000 gas × 10 gwei = 0.001 ETH.
        { hash: "0xbb", timeStamp: ts("2024-03-01T10:00:00Z"), from: ME, to: ROUTER, value: "500000000000000000", gasUsed: "100000", gasPrice: "10000000000", isError: "0", functionName: "swapExactETHForTokens(uint256 amountOutMin, address[] path)" },
        // Failed: only the fee (100000 × 20 gwei = 0.002 ETH).
        { hash: "0xcc", timeStamp: ts("2024-04-01T10:00:00Z"), from: ME, to: ROUTER, value: "100000000000000000", gasUsed: "100000", gasPrice: "20000000000", isError: "1", functionName: "swap()" },
      ];
      const size = Number(q.get("offset"));
      const slice = all.filter(inBlocks).slice((page - 1) * size, page * size);
      return slice.length ? ok(slice) : none();
    }
    if (q.get("action") === "txlistinternal")
      // A contract paid out 0.25 ETH to the wallet.
      return ok([{ hash: "0xff", timeStamp: ts("2024-05-01T10:00:00Z"), from: ROUTER, to: ME, value: "250000000000000000", isError: "0" }]);
    if (q.get("action") === "tokentx")
      return ok([
        { hash: "0xbb", timeStamp: ts("2024-03-01T10:00:00Z"), from: ROUTER, to: ME, value: "1600000000", tokenSymbol: "USDC", tokenDecimal: "6", contractAddress: USDC },
        // Spam token with a web address for a name: left out.
        { hash: "0xdd", timeStamp: ts("2024-03-02T10:00:00Z"), from: OTHER, to: ME, value: "1000", tokenSymbol: "visit-claim.xyz for $$$", tokenDecimal: "0" },
      ]);
    return none();
  }) as Fetch;
  return { f, urls };
}

const stored0 = (res: { json: () => { transactions: { date: string }[] } }) => res.json().transactions;

describe("EVM transaction history (Etherscan)", () => {
  it("needs a key, imports coin, internal and token activity once, and skips spam", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cl-evm-"));
    const keysFile = join(dir, "keys.json");
    const net = fakeEtherscan();
    const app = buildApp({ fetch: net.f, keysFile, pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();

    const noKey = await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` });
    expect(noKey.statusCode).toBe(400);
    expect(noKey.json().error).toContain("Etherscan API key");

    expect((await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: "bad key!" } })).statusCode).toBe(400);
    const saved = (await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } })).json();
    expect(saved.etherscan).toEqual({ set: true, ends: "5678" });
    // The key is kept out of the books and out of backups.
    expect(JSON.parse(readFileSync(keysFile, "utf8")).keys.etherscan).toBe(KEY);
    expect((await app.inject({ url: "/api/backup" })).body).not.toContain(KEY);

    const r = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(r).toMatchObject({ imported: 4, alreadyThere: 0, read: { transactions: 3, internal: 1, tokenTransfers: 2 }, truncated: false, skippedTokens: 1 });
    expect(net.urls.every((u) => u.includes("chainid=1&"))).toBe(true);
    const dates = stored0(await app.inject({ url: "/api/backup" })).map((t: { date: string }) => t.date).sort();
    expect([r.from, r.to]).toEqual([dates[0], dates.at(-1)]);

    const stored = (await app.inject({ url: "/api/backup" })).json().transactions;
    const s = Object.fromEntries(stored.map((t: { txHash: string }) => [t.txHash, t]));
    expect(s["0xaa"]).toMatchObject({ received: { asset: "ETH", amount: "1.5" }, source: "chain", date: "2024-02-01T10:00:00.000Z" });
    expect(s["0xaa"].fee).toBeUndefined();
    expect(s["0xbb"]).toMatchObject({ sent: { asset: "ETH", amount: "0.5" }, received: { asset: "USDC", amount: "1600" }, fee: { asset: "ETH", amount: "0.001" }, description: "On-chain: swapExactETHForTokens" });
    expect(s["0xcc"]).toMatchObject({ fee: { asset: "ETH", amount: "0.002" }, description: "Failed transaction (fee only)" });
    expect(s["0xcc"].sent).toBeUndefined();
    expect(s["0xff"]).toMatchObject({ received: { asset: "ETH", amount: "0.25" } });

    // Running it again adds nothing.
    const again = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(again).toMatchObject({ imported: 0, alreadyThere: 4, from: null, to: null });
  });

  it("refuses wallets that aren't EVM, a wrong key, and networks outside the free plan", async () => {
    const app = buildApp({ fetch: fakeEtherscan({ chainRefused: 8453 }).f, pause: 0 });
    const btc = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Cold", network: "Bitcoin", address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq" } })).json();
    expect((await app.inject({ method: "POST", url: `/api/wallets/${btc.id}/history` })).json().error).toContain("EVM networks");
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: "WRONGKEYWRONGKEYWRONGKEY" } });
    const r = await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` });
    expect(r.json().error).toBe("Etherscan refused the API key. Check it in Settings → API keys.");
    expect((await app.inject({ url: "/api/transactions" })).json().rows).toHaveLength(0);

    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const base = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Base wallet", network: "Base", address: ME } })).json();
    const refused = await app.inject({ method: "POST", url: `/api/wallets/${base.id}/history` });
    expect(refused.json().error).toContain("free plan doesn't include Base");
  });
});

describe("Import history for chosen dates", () => {
  it("only adds transactions on the chosen days and asks Etherscan for that block range", async () => {
    const net = fakeEtherscan();
    const app = buildApp({ fetch: net.f, pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const url = `/api/wallets/${w.id}/history`;
    expect((await app.inject({ method: "POST", url, payload: { from: "2024-05-01", to: "2024-02-01" } })).json().error).toBe("The From date is after the To date");
    expect((await app.inject({ method: "POST", url, payload: { from: "12/03/2024" } })).statusCode).toBe(400);

    // March 1 to April 1 (inclusive): the swap (0xbb) and the failed transaction (0xcc).
    const r = (await app.inject({ method: "POST", url, payload: { from: "2024-03-01", to: "2024-04-01" } })).json();
    expect(r).toMatchObject({ imported: 2, from: "2024-03-01T10:00:00.000Z", to: "2024-04-01T10:00:00.000Z" });
    const lists = net.urls.map((u) => new URL(u).searchParams).filter((q) => q.get("module") === "account");
    expect(lists.every((q) => q.get("startblock") === ts("2024-03-01T00:00:00Z") && q.get("endblock") === ts("2024-04-01T23:59:59Z"))).toBe(true);
    const hashes = () => (app.inject({ url: "/api/backup" }) as Promise<{ json: () => { transactions: { txHash: string }[] } }>).then((x) => x.json().transactions.map((t) => t.txHash).sort());
    expect(await hashes()).toEqual(["0xbb", "0xcc"]);

    // Only a From date: everything from then on; days already imported are skipped.
    const later = (await app.inject({ method: "POST", url, payload: { from: "2024-04-01", to: "" } })).json();
    expect(later).toMatchObject({ imported: 1, alreadyThere: 1 });
    expect(await hashes()).toEqual(["0xbb", "0xcc", "0xff"]);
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

describe("Fake and spam tokens", () => {
  const FAKE_USDC = "0xcb7bcc81000000000000000000000000000da711";
  const FAKE_ETH = "0x4444444444444444444444444444444444444444";
  const LURE = "0x5555555555555555555555555555555555555555";
  const LOOKALIKE = "0x1111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1111"; // poisoning: looks like ME
  const PYUSD = "0x6c3ea9036406852006290770bedfcaba0e23a0e8";
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const tok = (hash: string, day: string, contract: string, symbol: string, value: string, extra: Record<string, string> = {}) => ({
    hash, timeStamp: ts(`${day}T10:00:00Z`), from: OTHER, to: ME, value, tokenSymbol: symbol, tokenDecimal: "6", contractAddress: contract, ...extra,
  });
  const transfers = [
    tok("0x01", "2026-11-03", USDC, "USDC", "500000000"), // real 500 USDC
    tok("0x02", "2026-11-09", FAKE_USDC, "USDC", "332106347"), // the fake 332.106347 USDC
    tok("0x03", "2026-11-10", USDC, "USDC", "0", { from: ME, to: LOOKALIKE }), // zero-value poisoning
    tok("0x04", "2026-11-11", FAKE_ETH, "ETH", "1000000", { tokenDecimal: "18" }), // an "ETH" token
    tok("0x05", "2026-11-12", LURE, "GIFT", "1000", { tokenName: "Claim rewards at gift-usdt.xyz" }),
    tok("0x06", "2026-11-13", PYUSD, "PYUSD", "25000000"), // real PYUSD
  ];
  const fake = () =>
    (async (input: string | URL) => {
      const q = new URL(String(input)).searchParams;
      if (q.get("module") === "block") return json({ status: "1", message: "OK", result: q.get("timestamp") });
      if (q.get("action") === "tokentx") return json({ status: "1", message: "OK", result: transfers });
      return json({ status: "0", message: "No transactions found", result: [] });
    }) as Fetch;

  it("keeps fake look-alike and spam tokens out of the books, sets them aside, and can trust one", async () => {
    const app = buildApp({ fetch: fake(), pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "lit", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const r = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(r).toMatchObject({ imported: 2, spam: 3, spamNew: 3, spamRemoved: 0, zeroValue: 1 });

    const books = (await app.inject({ url: "/api/backup" })).json();
    expect(books.transactions.map((t: { received: unknown }) => t.received)).toEqual([{ asset: "USDC", amount: "500" }, { asset: "PYUSD", amount: "25" }]);
    // Balance check will only read the real contracts.
    expect(books.tokenContracts.map((c: { address: string }) => c.address).sort()).toEqual([PYUSD, USDC]);

    const spam = (await app.inject({ url: "/api/spam" })).json().rows;
    expect(spam.map((x: { txHash: string }) => x.txHash).sort()).toEqual(["0x02", "0x04", "0x05"]);
    const fakeUsdc = spam.find((x: { txHash: string }) => x.txHash === "0x02");
    expect(fakeUsdc).toMatchObject({ wallet: "lit", asset: "USDC", amount: "332.106347", contract: FAKE_USDC, direction: "in" });
    expect(fakeUsdc.reason).toContain("Fake USDC");
    expect(spam.find((x: { txHash: string }) => x.txHash === "0x04").reason).toContain("Fake ETH");
    expect(spam.find((x: { txHash: string }) => x.txHash === "0x05").reason).toContain("advertises");

    // Balances and reports only see the real USDC.
    const usdcHeld = (await app.inject({ url: "/api/transactions" })).json().rows.filter((x: { asset: string }) => x.asset === "USDC");
    expect(usdcHeld.map((x: { runningBalance: string }) => x.runningBalance)).toEqual(["500"]);

    // Running it again doesn't add the spam twice.
    expect((await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json()).toMatchObject({ imported: 0, spam: 3, spamNew: 0 });

    // "Not spam" books that token's transfers and trusts its contract from then on.
    const gift = spam.find((x: { txHash: string }) => x.txHash === "0x05");
    expect((await app.inject({ method: "POST", url: `/api/spam/${gift.id}/trust` })).json()).toEqual({ booked: 1 });
    const after = (await app.inject({ url: "/api/spam" })).json();
    expect(after.rows).toHaveLength(2);
    expect(after.trusted).toEqual([{ network: "Ethereum", address: LURE, symbol: "GIFT" }]);
    expect((await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json()).toMatchObject({ imported: 0, spam: 2 });
  });

  it("takes a fake token that an earlier import had booked back out of the books", async () => {
    const app = buildApp({ fetch: fake(), pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "lit", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    // Books from before this check: the fake USDC was booked and its contract saved for Balance check.
    const books = (await app.inject({ url: "/api/backup" })).json();
    const now = "2026-11-20T00:00:00.000Z";
    books.transactions.push({ id: "old1", date: "2026-11-09T10:00:00.000Z", wallet: "lit", received: { asset: "USDC", amount: "332.106347" }, txHash: "0x02", description: "On-chain transaction", source: "chain", createdAt: now, updatedAt: now });
    books.tokenContracts.push({ network: "Ethereum", symbol: "USDC", address: FAKE_USDC });
    expect((await app.inject({ method: "POST", url: "/api/restore", payload: books })).statusCode).toBe(200);

    const r = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(r).toMatchObject({ imported: 2, spamRemoved: 1 });
    const after = (await app.inject({ url: "/api/backup" })).json();
    expect(after.transactions.some((t: { id: string }) => t.id === "old1")).toBe(false);
    expect(after.tokenContracts.some((c: { address: string }) => c.address === FAKE_USDC)).toBe(false);
  });
});

describe("Busy wallets past Etherscan's 10,000-record limit", () => {
  it("reads every window, so spam no longer pushes the newest real transfers out of the books", async () => {
    const SPAMMER = "0x9999999999999999999999999999999999999999";
    // 23,000 fake "USDC" transfers, 50 per block, then real USDC near the end (some sharing a block with spam).
    const rows: Record<string, string>[] = [];
    for (let i = 0; i < 23_000; i++)
      rows.push({ hash: `0xs${i}`, blockNumber: String(1000 + Math.floor(i / 50)), timeStamp: ts("2026-11-01T00:00:00Z"), from: OTHER, to: ME, value: "7000000", tokenSymbol: "USDC", tokenDecimal: "6", contractAddress: SPAMMER });
    // Real transfers sit in the block where the first window ends (10,000th record), so the seam is tested.
    const seam = String(1000 + Math.floor(9_999 / 50));
    rows.splice(9_990, 0, { hash: "0xr1", blockNumber: seam, timeStamp: ts("2026-11-02T00:00:00Z"), from: OTHER, to: ME, value: "100000000", tokenSymbol: "USDC", tokenDecimal: "6", contractAddress: USDC });
    rows.push({ hash: "0xr2", blockNumber: "99999", timeStamp: ts("2026-12-01T00:00:00Z"), from: OTHER, to: ME, value: "250000000", tokenSymbol: "USDC", tokenDecimal: "6", contractAddress: USDC });
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const f = (async (input: string | URL) => {
      const q = new URL(String(input)).searchParams;
      if (q.get("action") !== "tokentx") return json({ status: "0", message: "No transactions found", result: [] });
      const page = Number(q.get("page"));
      const size = Number(q.get("offset"));
      // Like Etherscan: page × offset may not pass 10,000.
      if (page * size > 10_000) return json({ status: "0", message: "NOTOK", result: "Result window is too large" });
      const from = Number(q.get("startblock"));
      const slice = rows.filter((r) => Number(r.blockNumber) >= from).slice((page - 1) * size, page * size);
      return slice.length ? json({ status: "1", message: "OK", result: slice }) : json({ status: "0", message: "No transactions found", result: [] });
    }) as Fetch;
    const app = buildApp({ fetch: f, pause: 0 });
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "lit", network: "Ethereum", address: ME } })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const r = (await app.inject({ method: "POST", url: `/api/wallets/${w.id}/history` })).json();
    expect(r).toMatchObject({ imported: 2, truncated: false, spam: 23_000, read: { tokenTransfers: 23_002 } });
    const books = (await app.inject({ url: "/api/backup" })).json();
    expect(books.transactions.map((t: { received: unknown }) => t.received)).toEqual([{ asset: "USDC", amount: "100" }, { asset: "USDC", amount: "250" }]);
  });
});

describe("New transactions fetched when the app opens", () => {
  const ago = (minutes: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutes * 60_000).toISOString();
  type Row = { hash: string; at: string };
  /** Etherscan with a list of incoming 1 ETH transactions that a test can add to. */
  const chain = (rows: Row[]) => {
    const state = { rows, calls: 0, fail: false, during: undefined as undefined | (() => Promise<unknown>) };
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const f = (async (input: string | URL) => {
      const q = new URL(String(input)).searchParams;
      state.calls++;
      if (state.fail) return json({ status: "0", message: "NOTOK", result: "Max rate limit reached" });
      if (q.get("module") === "block") return json({ status: "1", message: "OK", result: q.get("timestamp") });
      const run = state.during;
      state.during = undefined;
      await run?.();
      const hit = q.get("action") === "txlist" ? state.rows.filter((r) => Number(ts(r.at)) >= Number(q.get("startblock")) && Number(ts(r.at)) <= Number(q.get("endblock"))) : [];
      return hit.length
        ? json({ status: "1", message: "OK", result: hit.map((r) => ({ hash: r.hash, timeStamp: ts(r.at), from: OTHER, to: ME, value: "1000000000000000000", isError: "0" })) })
        : json({ status: "0", message: "No transactions found", result: [] });
    }) as Fetch;
    return { f, state };
  };
  const setup = async (rows: Row[]) => {
    const net = chain(rows);
    const app = buildApp({ fetch: net.f, pause: 0 });
    const wallet = { name: "lit", network: "Ethereum", address: ME };
    const w = (await app.inject({ method: "POST", url: "/api/wallets", payload: wallet })).json();
    await app.inject({ method: "PUT", url: "/api/keys", payload: { etherscan: KEY } });
    const books = async () => (await app.inject({ url: "/api/backup" })).json();
    return {
      app, w, wallet, net: net.state, books,
      hashes: async () => (await books()).transactions.map((t: { txHash: string }) => t.txHash).sort(),
      importNow: (payload = {}) => app.inject({ method: "POST", url: `/api/wallets/${w.id}/history`, payload }),
      open: async () => (await app.inject({ method: "POST", url: "/api/wallets/fetch-new" })).json().results,
      /** Puts back the books as if the last read was this long ago. */
      readAt: async (at: string | undefined) => {
        const b = await books();
        if (at) b.historyRead[w.id] = at;
        else delete b.historyRead;
        expect((await app.inject({ method: "POST", url: "/api/restore", payload: b })).statusCode).toBe(200);
      },
    };
  };

  it("waits for the first import, then adds only what is new since the last read", async () => {
    const t = await setup([{ hash: "0x01", at: ago(5000) }]);
    expect(await t.open()).toEqual([]);
    expect(t.net.calls).toBe(0);

    await t.importNow();
    // Just read: reloading the page asks Etherscan for nothing.
    const calls = t.net.calls;
    expect(await t.open()).toEqual([]);
    expect(t.net.calls).toBe(calls);

    await t.readAt(ago(600));
    t.net.rows.push({ hash: "0x00", at: ago(700) }, { hash: "0x02", at: ago(60) }, { hash: "0x03", at: ago(2) });
    // 0x00 is from before the last read (e.g. deleted by the user); 0x03 is too fresh to be complete.
    expect(await t.open()).toEqual([{ wallet: "lit", imported: 1, spam: 0 }]);
    expect(await t.hashes()).toEqual(["0x01", "0x02"]);
    const b = await t.books();
    expect(b.audit.at(-1).details).toBe("Automatically fetched 1 transactions for lit from Ethereum (Etherscan)");
    // The fresh one is still ahead of the saved point, so the next opening gets it.
    expect(b.historyRead[t.w.id] < ago(2)).toBe(true);
  });

  it("continues from the newest imported transaction in books saved before this existed", async () => {
    const t = await setup([{ hash: "0x01", at: ago(5000) }]);
    await t.importNow();
    await t.readAt(undefined);
    t.net.rows.push({ hash: "0x02", at: ago(3000) });
    expect(await t.open()).toEqual([{ wallet: "lit", imported: 1, spam: 0 }]);
    expect(await t.hashes()).toEqual(["0x01", "0x02"]);
  });

  it("keeps the last point after a failure or an import that leaves a gap", async () => {
    const t = await setup([{ hash: "0x01", at: ago(20_000) }]);
    await t.importNow();
    const at = ago(10_000);
    await t.readAt(at);
    t.net.fail = true;
    expect((await t.open())[0].error).toContain("request limit");
    expect((await t.books()).historyRead[t.w.id]).toBe(at);

    t.net.fail = false;
    t.net.rows.push({ hash: "0x02", at: ago(9000) }, { hash: "0x03", at: ago(60) });
    await t.importNow({ from: ago(1500).slice(0, 10) });
    expect(await t.hashes()).toEqual(["0x01", "0x03"]);
    expect(await t.open()).toEqual([{ wallet: "lit", imported: 1, spam: 0 }]);
    expect(await t.hashes()).toEqual(["0x01", "0x02", "0x03"]);
  });

  it("respects the off switch, a past To date and a changed address", async () => {
    const t = await setup([{ hash: "0x01", at: ago(20_000) }, { hash: "0x02", at: ago(3000) }]);
    await t.importNow({ to: ago(10_000).slice(0, 10) });
    expect(await t.open()).toEqual([]);
    expect(await t.hashes()).toEqual(["0x01"]);

    await t.importNow();
    await t.readAt(ago(600));
    const s = (await t.app.inject({ url: "/api/state" })).json().settings;
    const settings = { method: s.method, pooling: s.pooling, taxYear: s.taxYear, priceMatchDays: s.priceMatchDays, priceStaleDays: s.priceStaleDays, reconTolerance: s.reconTolerance };
    await t.app.inject({ method: "PUT", url: "/api/settings", payload: { ...settings, autoFetch: false } });
    expect(await t.open()).toEqual([]);
    await t.app.inject({ method: "PUT", url: "/api/settings", payload: { ...settings, autoFetch: true } });

    await t.app.inject({ method: "PUT", url: `/api/wallets/${t.w.id}`, payload: { ...t.wallet, address: OTHER } });
    expect(await t.open()).toEqual([]);
  });

  it("adds nothing for a wallet deleted while it was being read, and shares one run between tabs", async () => {
    const t = await setup([{ hash: "0x01", at: ago(5000) }]);
    await t.importNow();
    await t.readAt(ago(600));
    t.net.rows.push({ hash: "0x02", at: ago(60) });
    const [a, b] = await Promise.all([t.open(), t.open()]);
    expect(a).toEqual(b);
    expect(await t.hashes()).toEqual(["0x01", "0x02"]);

    await t.readAt(ago(600));
    t.net.during = () => t.app.inject({ method: "DELETE", url: `/api/wallets/${t.w.id}` });
    expect(await t.open()).toEqual([]);
    expect(await t.hashes()).toEqual([]);
  });
});
