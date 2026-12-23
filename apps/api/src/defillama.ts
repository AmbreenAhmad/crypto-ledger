import { Decimal } from "@cryptoledger/core";
import { getJson, HOSTS, type Fetch } from "./live.js";
import { OFFICIAL } from "./spam.js";
import type { TokenContract } from "./store.js";

/**
 * End-of-day USD prices from DefiLlama's free coins API (no key). DefiLlama prices a token by its
 * contract address, so small tokens that no exchange lists are covered too. A symbol alone is
 * not enough: many tokens share one, so only the main coins below are looked up by name.
 */

/** Main coins, by the CoinGecko id DefiLlama uses for them. */
const MAIN_COINS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", XLM: "stellar", POL: "polygon-ecosystem-token", BNB: "binancecoin", AVAX: "avalanche-2",
  USDC: "usd-coin", USDT: "tether", PYUSD: "paypal-usd", DAI: "dai", WETH: "weth", WBTC: "wrapped-bitcoin",
  SOL: "solana", XRP: "ripple", ADA: "cardano", DOGE: "dogecoin", LTC: "litecoin", DOT: "polkadot", LINK: "chainlink", TRX: "tron",
};
/** DefiLlama's names for the app's networks. */
const CHAINS: Record<string, string> = {
  Ethereum: "ethereum", Base: "base", "Arbitrum One": "arbitrum", Optimism: "optimism",
  "Polygon PoS": "polygon", "BNB Smart Chain": "bsc", "Avalanche C-Chain": "avax",
};

/**
 * What DefiLlama should be asked for an asset: its main coin, or else the token contracts with that
 * symbol seen in imported history. A main coin's symbol on an unofficial contract is asked as well, so
 * that the two are compared rather than assumed to be the same.
 */
export function llamaCoins(asset: string, contracts: TokenContract[]): string[] {
  const sym = asset.toUpperCase();
  const main = Object.hasOwn(MAIN_COINS, sym) ? MAIN_COINS[sym] : undefined;
  const coins = new Set<string>(main ? [`coingecko:${main}`] : []);
  for (const c of contracts) {
    const address = c.address.toLowerCase();
    if (c.symbol.toUpperCase() !== sym || !CHAINS[c.network] || OFFICIAL[c.network]?.[sym]?.has(address)) continue;
    coins.add(`${CHAINS[c.network]}:${address}`);
  }
  return [...coins];
}

/** DefiLlama's price must be from within this many hours of the end of the day. */
const SEARCH_HOURS = 4;
/** Days per request (they travel in the web address, which can't be too long). */
const DAYS_PER_REQUEST = 50;
/** DefiLlama rates each price from 0 to 1; weaker ones are reported, not recorded. */
const MIN_CONFIDENCE = 0.5;
/** Tokens sharing a symbol must agree within this share (e.g. one token on two networks). */
const MAX_SPREAD = 0.05;

/** The last second of a UTC day, in Unix seconds. */
const endOfDay = (day: string) => Date.parse(`${day}T23:59:59Z`) / 1000;

/** One coin's prices by day, or why a day has none. */
async function coinDays(f: Fetch, coin: string, days: string[]): Promise<Map<string, { price: Decimal } | { why: string }>> {
  const out = new Map<string, { price: Decimal } | { why: string }>();
  for (let i = 0; i < days.length; i += DAYS_PER_REQUEST) {
    const part = days.slice(i, i + DAYS_PER_REQUEST);
    const q = new URLSearchParams({ coins: JSON.stringify({ [coin]: part.map(endOfDay) }), searchWidth: `${SEARCH_HOURS}h` });
    let body: { coins?: Record<string, { prices?: unknown }> } | null;
    try {
      body = (await getJson(f, `${HOSTS.defillama}/batchHistorical?${q}`)) as typeof body;
    } catch (e) {
      for (const d of part) out.set(d, { why: (e as Error).message });
      continue;
    }
    if (!body?.coins || typeof body.coins !== "object") throw new Error("DefiLlama sent an answer the app doesn't understand");
    // Days without a price are simply left out of the answer, so each price is matched by its time.
    const list = Object.entries(body.coins).find(([k]) => k.toLowerCase() === coin)?.[1]?.prices;
    const prices = (Array.isArray(list) ? list : []).filter(
      (p): p is { timestamp: number; price: number; confidence?: number } => Number.isFinite(p?.timestamp) && Number.isFinite(p?.price) && p.price > 0,
    );
    for (const d of part) {
      const gap = (p: { timestamp: number }) => Math.abs(p.timestamp - endOfDay(d));
      const best = prices.filter((p) => gap(p) <= SEARCH_HOURS * 3600).sort((a, b) => gap(a) - gap(b))[0];
      if (!best) out.set(d, { why: `DefiLlama has no price for that day (${coin})` });
      else if ((best.confidence ?? 1) < MIN_CONFIDENCE) out.set(d, { why: `DefiLlama isn't sure of its price for that day (${coin})` });
      else out.set(d, { price: new Decimal(best.price) });
    }
  }
  return out;
}

/** End-of-day (UTC) prices for one asset. Same answer shape as coinbaseCloses. */
export async function llamaCloses(f: Fetch, asset: string, coins: string[], days: string[]): Promise<{ closes: Map<string, string>; missing: { day: string; why: string }[]; coin?: string }> {
  const closes = new Map<string, string>();
  const missing: { day: string; why: string }[] = [];
  const sorted = [...new Set(days)].sort();
  if (!coins.length) {
    const why = `DefiLlama needs ${asset}'s token contract, which the app learns from Import history. Otherwise try another source.`;
    return { closes, missing: sorted.map((day) => ({ day, why })) };
  }
  const answers = [];
  for (const c of coins) answers.push(await coinDays(f, c, sorted));
  for (const day of sorted) {
    const found = answers.map((a) => a.get(day)!);
    // The books hold every token with this symbol as one asset: a price is only right when it fits all.
    const failed = found.find((x) => "why" in x);
    if (failed && "why" in failed) {
      missing.push({ day, why: failed.why });
      continue;
    }
    const prices = found.flatMap((x) => ("price" in x ? [x.price] : []));
    const low = Decimal.min(...prices);
    if (Decimal.max(...prices).minus(low).gt(low.mul(MAX_SPREAD))) {
      missing.push({ day, why: `Different tokens in your books are called ${asset} and their prices don't agree. Record this price by hand.` });
      continue;
    }
    closes.set(day, prices[0]!.toFixed());
  }
  return { closes, missing, coin: coins[0] };
}
