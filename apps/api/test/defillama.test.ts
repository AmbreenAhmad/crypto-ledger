import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { llamaCloses, llamaCoins } from "../src/defillama.js";
import type { Fetch } from "../src/live.js";

const RIVER = "0xda7ad9dea9397cffddae2f8a052b82f1484252b3";
const at = (day: string) => Date.parse(`${day}T23:59:59Z`) / 1000;

/** Answers like coins.llama.fi/batchHistorical: unknown coins and days without a price are left out. */
function fakeLlama(prices: Record<string, Record<string, number | [price: number, confidence: number]>>) {
  const calls: { coins: Record<string, number[]>; url: URL }[] = [];
  const f = (async (input: string | URL) => {
    const url = new URL(String(input));
    const asked = JSON.parse(url.searchParams.get("coins")!) as Record<string, number[]>;
    calls.push({ coins: asked, url });
    const coins: Record<string, unknown> = {};
    for (const [coin, times] of Object.entries(asked)) {
      const rows = Object.entries(prices[coin] ?? {}).flatMap(([day, p]) => {
        const [price, confidence] = Array.isArray(p) ? p : [p, 0.99];
        return times.includes(at(day)) ? [{ timestamp: at(day) + 2, price, confidence }] : [];
      });
      if (rows.length) coins[coin] = { symbol: "X", prices: rows };
    }
    return new Response(JSON.stringify({ coins }), { status: 200 });
  }) as Fetch;
  return { f, calls };
}

describe("DefiLlama prices", () => {
  it("looks up main coins by name and other tokens by contract", () => {
    const contracts = [
      { network: "BNB Smart Chain", symbol: "RIVER", address: RIVER.toUpperCase().replace("0X", "0x") },
      { network: "Ethereum", symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
    ];
    expect(llamaCoins("BTC", contracts)).toEqual(["coingecko:bitcoin"]);
    expect(llamaCoins("USDC", contracts)).toEqual(["coingecko:usd-coin"]);
    expect(llamaCoins("RIVER", contracts)).toEqual([`bsc:${RIVER}`]);
    expect(llamaCoins("FOO", contracts)).toEqual([]);
    expect(llamaCoins("CONSTRUCTOR", contracts)).toEqual([]);
    // A token that only shares a main coin's symbol is compared with it, never assumed to be it.
    expect(llamaCoins("SOL", [{ network: "Ethereum", symbol: "SOL", address: RIVER }])).toEqual(["coingecko:solana", `ethereum:${RIVER}`]);
  });

  it("fills missing days without a key and says why a day has no price", async () => {
    const net = fakeLlama({ "coingecko:solana": { "2024-03-05": 131.25 } });
    const app = buildApp({ fetch: net.f });
    await app.inject({ method: "POST", url: "/api/wallets", payload: { name: "W" } });
    for (const [asset, date] of [["SOL", "2024-03-05"], ["SOL", "2019-03-05"], ["FOO", "2024-03-05"]])
      await app.inject({ method: "POST", url: "/api/transactions", payload: { date: `${date}T10:00:00Z`, wallet: "W", received: { asset, amount: "2" }, label: "airdrop" } });

    const st = (await app.inject({ url: "/api/settings/summary" })).json().settings;
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { ...st, priceSource: "defillama" } })).statusCode).toBe(200);
    const r = (await app.inject({ method: "POST", url: "/api/prices/fetch", payload: {} })).json();
    expect(r).toMatchObject({ source: "defillama", recorded: 1 });
    const why = (asset: string, day: string) => r.results.find((x: { asset: string }) => x.asset === asset).missing.find((m: { day: string }) => m.day === day).why;
    expect(why("SOL", "2019-03-05")).toBe("DefiLlama has no price for that day (coingecko:solana)");
    expect(why("FOO", "2024-03-05")).toContain("needs FOO's token contract");
    expect((await app.inject({ url: "/api/prices" })).json().rows).toEqual([
      { asset: "SOL", date: "2024-03-05", price: "131.25", source: "DefiLlama, end of day UTC: coingecko:solana" },
    ]);
    expect(net.calls.every((c) => c.url.origin + c.url.pathname === "https://coins.llama.fi/batchHistorical")).toBe(true);
  });

  it("keeps very small prices exact and leaves out prices DefiLlama is unsure of", async () => {
    const net = fakeLlama({ [`bsc:${RIVER}`]: { "2026-01-01": 1.234567e-14, "2026-01-02": [5, 0.2] } });
    const r = await llamaCloses(net.f, "RIVER", [`bsc:${RIVER}`], ["2026-01-02", "2026-01-01"]);
    expect([...r.closes]).toEqual([["2026-01-01", "0.00000000000001234567"]]);
    expect(r.missing).toEqual([{ day: "2026-01-02", why: `DefiLlama isn't sure of its price for that day (bsc:${RIVER})` }]);
  });

  it("records a price for a shared symbol only when every token agrees", async () => {
    const net = fakeLlama({ "ethereum:0xa": { "2026-01-01": 1, "2026-01-02": 1, "2026-01-03": 1 }, "base:0xb": { "2026-01-01": 1.01, "2026-01-02": 40 } });
    const r = await llamaCloses(net.f, "ABC", ["ethereum:0xa", "base:0xb"], ["2026-01-01", "2026-01-02", "2026-01-03"]);
    expect([...r.closes]).toEqual([["2026-01-01", "1"]]);
    expect(r.missing.map((m) => m.why)).toEqual([expect.stringContaining("don't agree"), "DefiLlama has no price for that day (base:0xb)"]);
  });

  it("splits many days into several requests and reports a refused one", async () => {
    const days = Array.from({ length: 120 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const net = fakeLlama({ "coingecko:bitcoin": Object.fromEntries(days.map((d) => [d, 90000])) });
    expect((await llamaCloses(net.f, "BTC", ["coingecko:bitcoin"], days)).closes.size).toBe(120);
    expect(net.calls.map((c) => c.coins["coingecko:bitcoin"]!.length)).toEqual([50, 50, 20]);
    const busy = (async () => new Response("{}", { status: 429 })) as Fetch;
    expect((await llamaCloses(busy, "BTC", ["coingecko:bitcoin"], days.slice(0, 1))).missing[0]!.why).toBe("coins.llama.fi answered 429");
  });
});
