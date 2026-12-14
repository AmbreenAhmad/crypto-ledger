/**
 * Live data from public, read-only, no-key APIs. These calls run on the computer where the app
 * runs, only when you press a button (Get prices, Check on-chain, Refresh balances).
 * Every answer is checked; nothing is guessed. Anything not read is reported, never shown as 0.
 */

export type Fetch = typeof fetch;

export const HOSTS = {
  coinbase: "https://api.exchange.coinbase.com",
  coinmarketcap: "https://pro-api.coinmarketcap.com",
  mempool: "https://mempool.space",
  horizon: "https://horizon.stellar.org",
} as const;

/** A well-known token contract (the symbol is what the books use). */
export interface EvmToken {
  symbol: string;
  address: string;
}
/**
 * EVM networks: a public JSON-RPC node for balances, the chain id (for history), the native coin,
 * and the main tokens read with Check on-chain. Decimals are read from each contract, not assumed.
 */
export const EVM_RPC: Record<string, { url: string; symbol: string; chainId: number; tokens: EvmToken[] }> = {
  Ethereum: {
    url: "https://ethereum-rpc.publicnode.com", symbol: "ETH", chainId: 1,
    tokens: [
      { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
      { symbol: "DAI", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F" },
      { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
      { symbol: "WBTC", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" },
    ],
  },
  Base: {
    url: "https://base-rpc.publicnode.com", symbol: "ETH", chainId: 8453,
    tokens: [
      { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      { symbol: "WETH", address: "0x4200000000000000000000000000000000000006" },
    ],
  },
  "Arbitrum One": {
    url: "https://arbitrum-one-rpc.publicnode.com", symbol: "ETH", chainId: 42161,
    tokens: [
      { symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
      { symbol: "USDT", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" },
      { symbol: "WETH", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1" },
    ],
  },
  Optimism: {
    url: "https://optimism-rpc.publicnode.com", symbol: "ETH", chainId: 10,
    tokens: [
      { symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
      { symbol: "WETH", address: "0x4200000000000000000000000000000000000006" },
    ],
  },
  "Polygon PoS": {
    url: "https://polygon-bor-rpc.publicnode.com", symbol: "POL", chainId: 137,
    tokens: [
      { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
      { symbol: "USDT", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F" },
    ],
  },
  "BNB Smart Chain": {
    url: "https://bsc-rpc.publicnode.com", symbol: "BNB", chainId: 56,
    tokens: [
      { symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955" },
      { symbol: "USDC", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" },
    ],
  },
  "Avalanche C-Chain": {
    url: "https://avalanche-c-chain-rpc.publicnode.com", symbol: "AVAX", chainId: 43114,
    tokens: [
      { symbol: "USDC", address: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E" },
      { symbol: "USDT", address: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7" },
    ],
  },
};

export const ADDRESS_RULES: Record<string, RegExp> = {
  Bitcoin: /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
  Stellar: /^G[A-Z2-7]{55}$/,
  evm: /^0x[0-9a-fA-F]{40}$/,
};

/** True when the text is a valid address for the network (Bitcoin, Stellar or EVM). */
export function looksLikeAddress(network: string, text: string): boolean {
  const rule = network in EVM_RPC ? ADDRESS_RULES.evm : ADDRESS_RULES[network];
  return !!rule && rule.test(text.trim());
}

/** Which networks the app can read, and why not otherwise. */
export function readable(network: string, address: string): { ok: true } | { ok: false; why: string } {
  const evm = network in EVM_RPC;
  if (network !== "Bitcoin" && network !== "Stellar" && !evm) return { ok: false, why: `Reading ${network} balances isn't supported yet` };
  const example = evm ? "0x followed by 40 letters and numbers" : network === "Bitcoin" ? "bc1… or 1… or 3…" : "G followed by 55 capital letters and numbers";
  if (!address) return { ok: false, why: `No address yet. Press Edit and paste the wallet's public address (${example}).` };
  const rule = evm ? ADDRESS_RULES.evm! : ADDRESS_RULES[network]!;
  if (evm && /^0x[0-9a-fA-F]{64}$/.test(address))
    return { ok: false, why: "The address is a transaction hash (0x + 64 characters), not a wallet address (0x + 40 characters). Press Edit and paste the wallet address." };
  if (!rule.test(address)) return { ok: false, why: `"${address}" is not a valid ${network} address (${example}). Press Edit to fix it.` };
  return { ok: true };
}

/** Whole units from an integer amount of the smallest unit, exactly (no floating point). */
export function fromUnits(units: bigint, decimals: number): string {
  const neg = units < 0n;
  const s = (neg ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

async function getJson(f: Fetch, url: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(20_000), headers: { accept: "application/json", ...(init?.headers ?? {}) } });
  } catch (e) {
    throw new Error(`Could not reach ${new URL(url).host} (${(e as Error).message}). Check the internet connection.`);
  }
  if (res.status === 404) throw Object.assign(new Error(`${new URL(url).host}: not found`), { notFound: true });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

export interface ReadBalance {
  asset: string;
  quantity: string;
}

/** Reads one wallet's current balances from its network. */
export async function readWallet(f: Fetch, network: string, address: string): Promise<{ balances: ReadBalance[]; source: string }> {
  const r = readable(network, address);
  if (!r.ok) throw new Error(r.why);
  if (network === "Bitcoin") {
    const d = (await getJson(f, `${HOSTS.mempool}/api/address/${address}`)) as { chain_stats?: { funded_txo_sum?: unknown; spent_txo_sum?: unknown } };
    const cs = d.chain_stats;
    if (!cs || !Number.isSafeInteger(cs.funded_txo_sum) || !Number.isSafeInteger(cs.spent_txo_sum)) throw new Error("mempool.space sent an answer the app doesn't understand");
    const sats = BigInt(cs.funded_txo_sum as number) - BigInt(cs.spent_txo_sum as number);
    return { balances: [{ asset: "BTC", quantity: fromUnits(sats, 8) }], source: "mempool.space (confirmed)" };
  }
  if (network === "Stellar") {
    let d: { balances?: { asset_type?: string; asset_code?: string; balance?: string }[] };
    try {
      d = (await getJson(f, `${HOSTS.horizon}/accounts/${address}`)) as typeof d;
    } catch (e) {
      if ((e as { notFound?: boolean }).notFound) return { balances: [{ asset: "XLM", quantity: "0" }], source: "Horizon (account not created yet)" };
      throw e;
    }
    if (!Array.isArray(d.balances)) throw new Error("Horizon sent an answer the app doesn't understand");
    const balances = d.balances.map((b) => {
      if (typeof b.balance !== "string" || !/^\d+(\.\d{1,7})?$/.test(b.balance)) throw new Error("Horizon sent a balance the app doesn't understand");
      const asset = b.asset_type === "native" ? "XLM" : b.asset_code;
      if (!asset || !/^[A-Za-z0-9]{1,12}$/.test(asset)) throw new Error("Horizon sent an asset code the app doesn't understand");
      return { asset: asset.toUpperCase(), quantity: b.balance.replace(/\.?0+$/, "") || "0" };
    });
    return { balances, source: "Horizon (Stellar)" };
  }
  return readEvm(f, EVM_RPC[network]!, address);
}

const BALANCE_OF = "0x70a08231";
const DECIMALS = "0x313ce567";
const word = (hex: string) => hex.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const isHex = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v);

/** Native coin plus the listed tokens, in one batched JSON-RPC request. */
async function readEvm(f: Fetch, rpc: (typeof EVM_RPC)[string], address: string): Promise<{ balances: ReadBalance[]; source: string }> {
  const host = new URL(rpc.url).host;
  const calls = [
    { jsonrpc: "2.0", id: 0, method: "eth_getBalance", params: [address, "latest"] },
    ...rpc.tokens.flatMap((t, i) => [
      { jsonrpc: "2.0", id: 2 * i + 1, method: "eth_call", params: [{ to: t.address, data: BALANCE_OF + word(address) }, "latest"] },
      { jsonrpc: "2.0", id: 2 * i + 2, method: "eth_call", params: [{ to: t.address, data: DECIMALS }, "latest"] },
    ]),
  ];
  const d = await getJson(f, rpc.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(calls) });
  if (!Array.isArray(d)) {
    const err = (d as { error?: { message?: string } })?.error?.message;
    throw new Error(err ? `${host}: ${err}` : `${host} sent an answer the app doesn't understand`);
  }
  const byId = new Map<number, unknown>();
  for (const r of d as { id?: unknown; result?: unknown }[]) if (typeof r?.id === "number" && !("error" in r && r.error)) byId.set(r.id, r.result);
  const native = byId.get(0);
  if (!isHex(native) || native === "0x") throw new Error(`${host} sent an answer the app doesn't understand`);
  const balances: ReadBalance[] = [{ asset: rpc.symbol, quantity: fromUnits(BigInt(native), 18) }];
  let tokensRead = 0;
  rpc.tokens.forEach((t, i) => {
    const bal = byId.get(2 * i + 1);
    const dec = byId.get(2 * i + 2);
    // A token that didn't answer properly is left out (and said so in the source), never shown as 0.
    if (!isHex(bal) || bal.length < 3 || !isHex(dec) || dec.length < 3) return;
    const decimals = Number(BigInt(dec));
    if (decimals > 36) return;
    tokensRead++;
    balances.push({ asset: t.symbol, quantity: fromUnits(BigInt(bal), decimals) });
  });
  const missed = rpc.tokens.length - tokensRead;
  return {
    balances,
    source: `${host} (${rpc.symbol} and ${tokensRead} listed token${tokensRead === 1 ? "" : "s"}${missed ? `; ${missed} didn't answer` : ""})`,
  };
}

// ---------------------------------------------------------------- Prices
const DAY = 86_400_000;
/** A number as a plain decimal string (no "1e-7" forms). */
const plainNumber = (n: number) => (/e/i.test(String(n)) ? n.toFixed(12).replace(/\.?0+$/, "") : String(n));

/**
 * Daily UTC closes from Coinbase Exchange's public USD candles. Returns the closes found and,
 * for every day asked for but not found, the reason. A day without a candle gets no price.
 */
export async function coinbaseCloses(f: Fetch, asset: string, days: string[]): Promise<{ closes: Map<string, string>; missing: { day: string; why: string }[] }> {
  const closes = new Map<string, string>();
  const missing: { day: string; why: string }[] = [];
  const sorted = [...new Set(days)].sort();
  // Coinbase returns at most 300 candles per request: split into windows.
  let i = 0;
  while (i < sorted.length) {
    const start = new Date(`${sorted[i]}T00:00:00Z`).getTime();
    let j = i;
    while (j + 1 < sorted.length && new Date(`${sorted[j + 1]}T00:00:00Z`).getTime() - start < 299 * DAY) j++;
    const end = new Date(`${sorted[j]}T00:00:00Z`).getTime() + DAY;
    const url = `${HOSTS.coinbase}/products/${encodeURIComponent(asset)}-USD/candles?granularity=86400&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    let rows: unknown;
    try {
      rows = await getJson(f, url);
    } catch (e) {
      const why = (e as { notFound?: boolean }).notFound ? `Coinbase has no ${asset}-USD market` : (e as Error).message;
      for (const d of sorted.slice(i, j + 1)) missing.push({ day: d, why });
      i = j + 1;
      continue;
    }
    if (!Array.isArray(rows)) throw new Error("Coinbase sent an answer the app doesn't understand");
    const byDay = new Map<string, string>();
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 5 || !Number.isFinite(r[0]) || !Number.isFinite(r[4]) || (r[4] as number) <= 0) continue;
      byDay.set(new Date((r[0] as number) * 1000).toISOString().slice(0, 10), plainNumber(r[4] as number));
    }
    for (const d of sorted.slice(i, j + 1)) {
      const c = byDay.get(d);
      if (c) closes.set(d, c);
      else missing.push({ day: d, why: "No Coinbase candle for that day" });
    }
    i = j + 1;
  }
  return { closes, missing };
}

/**
 * Daily USD prices from CoinMarketCap's historical quotes (needs an API key; the free Basic
 * plan covers about the last 12 months of daily history). The quote CoinMarketCap records for
 * each UTC day is used. Same answer shape as coinbaseCloses.
 */
export async function cmcCloses(f: Fetch, apiKey: string, asset: string, days: string[]): Promise<{ closes: Map<string, string>; missing: { day: string; why: string }[]; coin?: string }> {
  const closes = new Map<string, string>();
  const missing: { day: string; why: string }[] = [];
  const sorted = [...new Set(days)].sort();
  let coin: string | undefined;
  let i = 0;
  while (i < sorted.length) {
    const start = new Date(`${sorted[i]}T00:00:00Z`).getTime();
    let j = i;
    while (j + 1 < sorted.length && new Date(`${sorted[j + 1]}T00:00:00Z`).getTime() - start < 360 * DAY) j++;
    const end = new Date(`${sorted[j]}T00:00:00Z`).getTime() + DAY;
    const q = new URLSearchParams({
      symbol: asset, time_start: new Date(start).toISOString(), time_end: new Date(end).toISOString(),
      interval: "daily", convert: "USD", count: "400",
    });
    const window = sorted.slice(i, j + 1);
    i = j + 1;
    let res: Response;
    try {
      res = await f(`${HOSTS.coinmarketcap}/v3/cryptocurrency/quotes/historical?${q}`, {
        headers: { accept: "application/json", "X-CMC_PRO_API_KEY": apiKey },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new Error(`Could not reach pro-api.coinmarketcap.com (${(e as Error).message}). Check the internet connection.`);
    }
    const body = (await res.json().catch(() => ({}))) as { status?: { error_code?: number | string; error_message?: string | null }; data?: unknown };
    const msg = body.status?.error_message ?? "";
    if (res.status === 401) throw new Error("CoinMarketCap refused the API key. Check it in Settings → API keys.");
    if (res.status === 429) throw new Error("CoinMarketCap's request limit was reached. Wait a minute and try again.");
    if (res.status === 403 || /plan|subscription/i.test(msg)) {
      // The free plan has about 12 months of daily history; older days aren't available.
      for (const d of window) missing.push({ day: d, why: "CoinMarketCap's plan doesn't include this date (the free plan has about the last 12 months)" });
      continue;
    }
    if (res.status === 400 && /symbol/i.test(msg)) {
      for (const d of window) missing.push({ day: d, why: `CoinMarketCap doesn't know the symbol ${asset}` });
      continue;
    }
    if (!res.ok) throw new Error(`CoinMarketCap: ${msg || `answered ${res.status}`}`);
    // For a symbol, CoinMarketCap answers a list of coins using it; the first is taken and named in the source.
    const list = (body.data as Record<string, unknown> | undefined)?.[asset] ?? (body.data as Record<string, unknown> | undefined)?.[asset.toUpperCase()];
    const entry = (Array.isArray(list) ? list[0] : list) as { id?: number; name?: string; quotes?: { timestamp?: string; quote?: { USD?: { price?: unknown } } }[] } | undefined;
    if (!entry || !Array.isArray(entry.quotes)) {
      for (const d of window) missing.push({ day: d, why: `CoinMarketCap has no ${asset} prices` });
      continue;
    }
    coin = `${entry.name ?? asset} (id ${entry.id ?? "?"})`;
    const byDay = new Map<string, string>();
    for (const qt of entry.quotes) {
      const p = qt.quote?.USD?.price;
      if (!qt.timestamp || typeof p !== "number" || !Number.isFinite(p) || p <= 0) continue;
      byDay.set(qt.timestamp.slice(0, 10), plainNumber(p));
    }
    for (const d of window) {
      const c = byDay.get(d);
      if (c) closes.set(d, c);
      else missing.push({ day: d, why: "No CoinMarketCap price for that day" });
    }
  }
  return { closes, missing, coin };
}
