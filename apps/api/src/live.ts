/**
 * Live data from public, read-only, no-key APIs. These calls run on the computer where the app
 * runs, only when you press a button (Get prices, Check on-chain, Refresh balances).
 * Every answer is checked; nothing is guessed. Anything not read is reported, never shown as 0.
 */

export type Fetch = typeof fetch;

export const HOSTS = {
  coinbase: "https://api.exchange.coinbase.com",
  mempool: "https://mempool.space",
  horizon: "https://horizon.stellar.org",
} as const;

/** EVM networks read with a public JSON-RPC node (native coin only). */
export const EVM_RPC: Record<string, { url: string; symbol: string }> = {
  Ethereum: { url: "https://ethereum-rpc.publicnode.com", symbol: "ETH" },
  Base: { url: "https://base-rpc.publicnode.com", symbol: "ETH" },
  "Arbitrum One": { url: "https://arbitrum-one-rpc.publicnode.com", symbol: "ETH" },
  Optimism: { url: "https://optimism-rpc.publicnode.com", symbol: "ETH" },
  "Polygon PoS": { url: "https://polygon-bor-rpc.publicnode.com", symbol: "POL" },
  "BNB Smart Chain": { url: "https://bsc-rpc.publicnode.com", symbol: "BNB" },
  "Avalanche C-Chain": { url: "https://avalanche-c-chain-rpc.publicnode.com", symbol: "AVAX" },
};

export const ADDRESS_RULES: Record<string, RegExp> = {
  Bitcoin: /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
  Stellar: /^G[A-Z2-7]{55}$/,
  evm: /^0x[0-9a-fA-F]{40}$/,
};

/** Which networks the app can read, and why not otherwise. */
export function readable(network: string, address: string): { ok: true } | { ok: false; why: string } {
  const evm = network in EVM_RPC;
  if (network !== "Bitcoin" && network !== "Stellar" && !evm) return { ok: false, why: `Reading ${network} balances isn't supported yet` };
  if (!address) return { ok: false, why: "No address on this connection" };
  const rule = evm ? ADDRESS_RULES.evm! : ADDRESS_RULES[network]!;
  if (!rule.test(address)) return { ok: false, why: `"${address}" is not a valid ${network} address` };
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
  const rpc = EVM_RPC[network]!;
  const d = (await getJson(f, rpc.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
  })) as { result?: unknown; error?: { message?: string } };
  if (d.error) throw new Error(`${new URL(rpc.url).host}: ${d.error.message ?? "error"}`);
  if (typeof d.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(d.result)) throw new Error(`${new URL(rpc.url).host} sent an answer the app doesn't understand`);
  return { balances: [{ asset: rpc.symbol, quantity: fromUnits(BigInt(d.result), 18) }], source: `${new URL(rpc.url).host} (${rpc.symbol} only; tokens not read)` };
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
