import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { fromUnits, readable, type Fetch } from "../src/live.js";
import { verifyAudit } from "../src/store.js";

const BTC_ADDR = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const XLM_ADDR = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const ETH_ADDR = "0x00000000219ab540356cBB839Cbe05303d7705Fa";

/** A stand-in for the internet: answers like the real public APIs, and records every URL asked. */
function fakeNet(routes: Record<string, (url: string, init?: RequestInit) => { status?: number; body: unknown }>) {
  const calls: string[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) throw new Error("getaddrinfo ENOTFOUND");
    const r = routes[key]!(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as Fetch;
  return { f, calls };
}
const candle = (day: string, close: number) => [Date.parse(`${day}T00:00:00Z`) / 1000, close * 0.9, close * 1.1, close, close];

describe("Live prices and on-chain balances (public APIs, faked here)", () => {
  it("fills missing prices with Coinbase daily closes, once, and reports what it couldn't get", async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const net = fakeNet({
      "https://api.exchange.coinbase.com/products/SOL-USD/": () => ({ body: [candle("2024-03-05", 131.25)] }),
      "https://api.exchange.coinbase.com/products/BTC-USD/": () => ({ body: [candle(yesterday, 97000.5)] }),
      "https://api.exchange.coinbase.com/products/FOO-USD/": () => ({ status: 404, body: { message: "NotFound" } }),
    });
    const app = buildApp({ fetch: net.f });
    await app.inject({ method: "POST", url: "/api/sample" });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-03-05T10:00:00Z", wallet: "Ledger", received: { asset: "SOL", amount: "2" }, label: "airdrop" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-03-06T10:00:00Z", wallet: "Ledger", received: { asset: "FOO", amount: "5" }, label: "airdrop" } });

    const r = (await app.inject({ method: "POST", url: "/api/prices/fetch" })).json();
    const by = Object.fromEntries(r.results.map((x: { asset: string }) => [x.asset, x]));
    expect(by.SOL.recorded).toBeGreaterThanOrEqual(1);
    expect(by.BTC.recorded).toBe(1);
    expect(by.FOO.recorded).toBe(0);
    expect(by.FOO.missing[0].why).toBe("Coinbase has no FOO-USD market");
    // Only the needed day for SOL was asked (one window), with Coinbase's daily granularity.
    expect(net.calls.some((u) => u.includes("SOL-USD/candles?granularity=86400&start=2024-03-05"))).toBe(true);

    const prices = (await app.inject({ url: "/api/prices" })).json().rows;
    expect(prices.find((p: { asset: string; date: string }) => p.asset === "SOL" && p.date === "2024-03-05")).toMatchObject({ price: "131.25", source: "Coinbase Exchange (daily close, UTC)" });
    const tx = (await app.inject({ url: "/api/transactions" })).json().rows;
    expect(tx.find((t: { asset: string }) => t.asset === "SOL").status.priceNeeded).toBe(false);

    // Asking again only retries what is still missing.
    const again = (await app.inject({ method: "POST", url: "/api/prices/fetch" })).json();
    // SOL is still held, and the fake has no candle for yesterday, so that day is asked again.
    expect(again.results.map((x: { asset: string }) => x.asset).sort()).toEqual(["FOO", "SOL"]);
    expect(again.results.find((x: { asset: string }) => x.asset === "SOL").missing.map((m: { day: string }) => m.day)).toEqual([yesterday]);
    expect(verifyAudit((await app.inject({ url: "/api/backup" })).json().audit).firstBroken).toBe(-1);
  });

  it("splits long ranges into windows of at most 300 days", async () => {
    const net = fakeNet({ "https://api.exchange.coinbase.com/": () => ({ body: [] }) });
    const app = buildApp({ fetch: net.f });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "W" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2023-01-01T00:00:00Z", wallet: "W", received: { asset: "SOL", amount: "1" }, label: "airdrop" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-06-01T00:00:00Z", wallet: "W", received: { asset: "SOL", amount: "1" }, label: "airdrop" } });
    const r = (await app.inject({ method: "POST", url: "/api/prices/fetch" })).json();
    // 2023-01-01 and 2024-06-01 are more than 300 days apart, and yesterday's close is far later again.
    expect(net.calls.filter((u) => u.includes("SOL-USD"))).toHaveLength(3);
    expect(r.recorded).toBe(0);
    expect(r.results[0].missing.every((m: { why: string }) => m.why === "No Coinbase candle for that day")).toBe(true);
  });

  it("reads Bitcoin, Stellar and EVM wallets and compares them with the books", async () => {
    const net = fakeNet({
      [`https://mempool.space/api/address/${BTC_ADDR}`]: () => ({ body: { chain_stats: { funded_txo_sum: 9_000_000, spent_txo_sum: 10_000 } } }),
      [`https://horizon.stellar.org/accounts/${XLM_ADDR}`]: () => ({ status: 404, body: {} }),
      "https://ethereum-rpc.publicnode.com": (_u, init) => {
        const calls = JSON.parse(String(init?.body));
        expect(calls[0]).toMatchObject({ method: "eth_getBalance", params: [ETH_ADDR, "latest"] });
        // 2 ETH; USDC (6 decimals) 1,234.5; every other token 0; DAI doesn't answer.
        return { body: calls.map((c: { id: number; method: string; params: [{ to: string; data: string }] }) => {
          if (c.method === "eth_getBalance") return { jsonrpc: "2.0", id: c.id, result: "0x1bc16d674ec80000" };
          const token = c.params[0].to.toLowerCase();
          if (token === "0x6b175474e89094c44da98b954eedeac495271d0f") return { jsonrpc: "2.0", id: c.id, error: { code: -32000, message: "execution reverted" } };
          const usdc = token === "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
          if (c.params[0].data === "0x313ce567") return { jsonrpc: "2.0", id: c.id, result: "0x" + (usdc ? 6 : 18).toString(16).padStart(64, "0") };
          expect(c.params[0].data).toBe("0x70a08231" + ETH_ADDR.slice(2).toLowerCase().padStart(64, "0"));
          return { jsonrpc: "2.0", id: c.id, result: "0x" + (usdc ? 1_234_500_000n : 0n).toString(16).padStart(64, "0") };
        }) };
      },
    });
    const app = buildApp({ fetch: net.f });
    await app.inject({ method: "POST", url: "/api/sample" });
    const ws = (await app.inject({ url: "/api/state" })).json().wallets;
    const ledger = ws.find((w: { name: string }) => w.name === "Ledger");
    await app.inject({ method: "PUT", url: `/api/wallets/${ledger.id}`, payload: { ...ledger, network: "Bitcoin", address: BTC_ADDR } });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Lobstr", network: "Stellar", address: XLM_ADDR } });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "MetaMask", network: "Ethereum", address: ETH_ADDR } });

    const one = (await app.inject({ method: "POST", url: `/api/wallets/${ledger.id}/check` })).json();
    expect(one.rows).toEqual([expect.objectContaining({ wallet: "Ledger", asset: "BTC", api: "0.0899", books: "0.0899", diff: "0", status: "MATCHED", source: "mempool.space (confirmed)" })]);

    const all = (await app.inject({ method: "POST", url: "/api/wallets/refresh" })).json().results;
    expect(all).toEqual([
      { wallet: "Coinbase", ok: false, skipped: "Reading Other network balances isn't supported yet" },
      { wallet: "Ledger", ok: true },
      { wallet: "Lobstr", ok: true },
      { wallet: "MetaMask", ok: true },
    ]);
    const rows = (await app.inject({ url: "/api/wallets/balances" })).json().rows;
    expect(rows.find((r: { wallet: string }) => r.wallet === "Lobstr")).toMatchObject({ asset: "XLM", api: "0", status: "MATCHED" });
    const mm = rows.filter((r: { wallet: string }) => r.wallet === "MetaMask");
    expect(mm.find((r: { asset: string }) => r.asset === "ETH")).toMatchObject({ api: "2", books: "0", diff: "-2", status: "DIFFERENCE" });
    // Tokens: USDC read; tokens at 0 that the books don't hold are left out; DAI didn't answer.
    expect(mm.map((r: { asset: string }) => r.asset).sort()).toEqual(["ETH", "USDC"]);
    expect(mm.find((r: { asset: string }) => r.asset === "USDC")).toMatchObject({ api: "1234.5", source: "ethereum-rpc.publicnode.com (ETH and 4 listed tokens; 1 didn't answer)" });
  });

  it("refuses unreadable wallets and reports network failures without saving a balance", async () => {
    const net = fakeNet({ "https://mempool.space/": () => ({ status: 503, body: {} }) });
    const app = buildApp({ fetch: net.f });
    const bad = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Typo", network: "Bitcoin", address: "bc1notreal" } })).json();
    const r = await app.inject({ method: "POST", url: `/api/wallets/${bad.id}/check` });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain("not a valid Bitcoin address");
    const ok = (await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "Cold", network: "Bitcoin", address: BTC_ADDR } })).json();
    const down = await app.inject({ method: "POST", url: `/api/wallets/${ok.id}/check` });
    expect(down.statusCode).toBe(500);
    expect(down.json().error).toBe("mempool.space answered 503");
    expect((await app.inject({ url: "/api/wallets/balances" })).json().rows).toEqual([]);
  });

  it("converts smallest units exactly and checks addresses", () => {
    expect(fromUnits(1n, 18)).toBe("0.000000000000000001");
    expect(fromUnits(123456789012345678901234n, 18)).toBe("123456.789012345678901234");
    expect(fromUnits(0n, 8)).toBe("0");
    expect(readable("Ethereum", ETH_ADDR)).toEqual({ ok: true });
    expect(readable("Solana", "x").ok).toBe(false);
    expect(readable("Stellar", "").ok).toBe(false);
  });
});

describe("DeFi Positions and Integrations", () => {
  const good = [
    "Wallet,Protocol,Market,Kind,Asset,Quantity,As Of,Source,Evidence",
    "Ledger,Aave V3,Ethereum main market,supplied,BTC,0.01,2024-12-31,app.aave.com,screenshot",
    "Ledger,Aave V3,Ethereum main market,borrowed,USD,100,2024-12-31,app.aave.com,",
    "Ledger,Aave V3,Ethereum main market,reward,BTC,0.0001,2024-12-31,app.aave.com,",
    ",Lido,stETH,none,,0,2024-12-31,checked,nothing held",
  ].join("\n");

  it("imports all or nothing, values positions, ties out by asset and removes a batch", async () => {
    const app = buildApp();
    await app.inject({ method: "POST", url: "/api/sample" });
    const imp = (body: string) => app.inject({ method: "POST", url: "/api/defi/import?file=aave.csv", payload: body, headers: { "content-type": "text/csv" } });

    const bad = (await imp(good + "\nNowhere,Aave V3,x,lent,BTC,-1,31/12/2024,,")).json();
    expect(bad.imported).toBe(0);
    expect(bad.issues[0].row).toBe(6);
    expect((await app.inject({ url: "/api/defi" })).json().recordedLines).toBe(0);

    expect((await imp(good)).json()).toEqual({ imported: 4, issues: [] });
    const d = (await app.inject({ url: "/api/defi" })).json();
    expect(d.asOf).toBe("2024-12-31");
    expect(d.tiles.protocols).toBe(1); // "none" lines are a check, not a position
    expect(num(d.tiles.borrowed)).toBe(100);
    expect(num(d.tiles.net)).toBeCloseTo(num(d.tiles.assets) - 100);
    expect(d.protocols[0].lines).toHaveLength(3);
    expect(d.tie.map((t: { asset: string }) => t.asset)).toEqual(["BTC", "USD"]);
    expect(d.tie[0]).toMatchObject({ inDefi: "0.01", wallet: null, difference: null });

    // Before the snapshot date, nothing.
    expect((await app.inject({ url: "/api/defi?asOf=2024-06-30" })).json().protocols).toEqual([]);

    const batch = d.imports[0].batch;
    await app.inject({ method: "DELETE", url: `/api/defi/imports/${batch}` });
    expect((await app.inject({ url: "/api/defi" })).json().recordedLines).toBe(0);
    const audit = (await app.inject({ url: "/api/audit" })).json();
    expect(JSON.stringify(audit)).toContain("Removed DeFi import aave.csv (4 lines)");
  });

  it("serves the template and integration previews built from the journal", async () => {
    const app = buildApp();
    const t = await app.inject({ url: "/api/defi/template.csv" });
    expect(t.body.split("\n")[0]).toBe("Wallet,Protocol,Market,Kind,Asset,Quantity,As Of,Source,Evidence");
    await app.inject({ method: "POST", url: "/api/sample" });
    const i = (await app.inject({ url: "/api/integrations" })).json();
    expect(i.quickbooks).toHaveLength(5);
    expect(i.netsuite).toHaveLength(5);
    for (const e of i.quickbooks) {
      const dr = e.Line.filter((l: { JournalEntryLineDetail: { PostingType: string } }) => l.JournalEntryLineDetail.PostingType === "Debit").reduce((s: number, l: { Amount: number }) => s + l.Amount, 0);
      const cr = e.Line.filter((l: { JournalEntryLineDetail: { PostingType: string } }) => l.JournalEntryLineDetail.PostingType === "Credit").reduce((s: number, l: { Amount: number }) => s + l.Amount, 0);
      expect(dr).toBeCloseTo(cr, 2);
    }
    expect(i.api.length).toBeGreaterThan(10);
    expect(i.webhooks.map((w: { event: string }) => w.event)).toContain("period.closed");
  });
});
const num = (v: string) => Number(v);

describe("CoinMarketCap prices", () => {
  const KEY = "1a2b3c4d-1111-2222-3333-444455556666";
  const fakeCmc = () => {
    const calls: { url: string; key: string | null }[] = [];
    const f = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = new Headers(init?.headers).get("X-CMC_PRO_API_KEY");
      calls.push({ url: url.toString(), key });
      const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (key !== KEY) return json(401, { status: { error_code: 1001, error_message: "This API Key is invalid." } });
      const sym = url.searchParams.get("symbol")!;
      // Older than the free plan allows.
      if (url.searchParams.get("time_start")!.startsWith("2022"))
        return json(403, { status: { error_code: 1006, error_message: "Your API Key subscription plan doesn't support this endpoint." } });
      if (sym === "SOL")
        return json(200, { status: { error_code: 0 }, data: { SOL: [{ id: 5426, name: "Solana", symbol: "SOL", quotes: [
          { timestamp: "2024-03-05T23:59:59.999Z", quote: { USD: { price: 131.25 } } },
          { timestamp: "2024-03-06T23:59:59.999Z", quote: { USD: { price: 140 } } },
        ] }] } });
      return json(200, { status: { error_code: 0 }, data: { [sym]: [] } });
    }) as Fetch;
    return { f, calls };
  };

  it("fetches daily prices with the key, names the coin, and reports dates outside the plan", async () => {
    const net = fakeCmc();
    const app = buildApp({ fetch: net.f });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "W" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-03-05T10:00:00Z", wallet: "W", received: { asset: "SOL", amount: "2" }, label: "airdrop" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2022-01-05T10:00:00Z", wallet: "W", received: { asset: "SOL", amount: "1" }, label: "airdrop" } });

    const noKey = await app.inject({ method: "POST", url: "/api/prices/fetch", payload: { source: "coinmarketcap" } });
    expect(noKey.statusCode).toBe(400);
    expect(noKey.json().error).toContain("CoinMarketCap API key");

    const saved = (await app.inject({ method: "PUT", url: "/api/keys", payload: { coinmarketcap: KEY } })).json();
    expect(saved).toEqual({ etherscan: { set: false, ends: null }, coinmarketcap: { set: true, ends: "6666" } });

    // The choice is remembered in Settings.
    const st = (await app.inject({ url: "/api/settings/summary" })).json().settings;
    await app.inject({ method: "PUT", url: "/api/settings", payload: { ...st, priceSource: "coinmarketcap" } });
    const r = (await app.inject({ method: "POST", url: "/api/prices/fetch", payload: {} })).json();
    expect(r.source).toBe("coinmarketcap");
    const sol = r.results.find((x: { asset: string }) => x.asset === "SOL");
    expect(sol.recorded).toBeGreaterThanOrEqual(1);
    expect(sol.missing.find((m: { day: string }) => m.day === "2022-01-05").why).toContain("free plan has about the last 12 months");
    const p = (await app.inject({ url: "/api/prices" })).json().rows.find((x: { asset: string; date: string }) => x.asset === "SOL" && x.date === "2024-03-05");
    expect(p).toMatchObject({ price: "131.25", source: "CoinMarketCap daily quote, UTC: Solana (id 5426)" });
    expect(net.calls.every((c) => c.url.startsWith("https://pro-api.coinmarketcap.com/v3/cryptocurrency/quotes/historical?"))).toBe(true);
    // Saving Settings without a source keeps the choice.
    await app.inject({ method: "PUT", url: "/api/settings", payload: { method: "FIFO", pooling: "wallet", taxYear: null, priceMatchDays: 1, priceStaleDays: 30, reconTolerance: "0.00000001" } });
    expect((await app.inject({ url: "/api/settings/summary" })).json().settings.priceSource).toBe("coinmarketcap");
  });

  it("reports a refused key", async () => {
    const app = buildApp({ fetch: fakeCmc().f });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "W" } });
    await app.inject({ method: "POST", url: "/api/transactions", payload: { date: "2024-03-05T10:00:00Z", wallet: "W", received: { asset: "SOL", amount: "2" }, label: "airdrop" } });
    await app.inject({ method: "PUT", url: "/api/keys", payload: { coinmarketcap: "00000000-0000-0000-0000-000000000000" } });
    const r = await app.inject({ method: "POST", url: "/api/prices/fetch", payload: { source: "coinmarketcap" } });
    expect(r.json().error).toBe("CoinMarketCap refused the API key. Check it in Settings → API keys.");
  });
});
