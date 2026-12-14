import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { EVM_RPC, fromUnits, type Fetch } from "./live.js";

/**
 * Transaction history for EVM wallets, from Blockscout's multichain API (needs a free API key
 * from dev.blockscout.com). Native-coin transactions and ERC-20 token transfers become
 * transactions in the books; NFTs and internal (contract-to-wallet) coin transfers are not read.
 */
export const BLOCKSCOUT = "https://api.blockscout.com";
const MAX_PAGES = 100; // per list, 50 items a page: up to 5,000 transactions and 5,000 token transfers
const PAUSE_MS = 250; // stays under the free plan's 5 requests a second

/** API keys, kept in their own file next to the books so backups never carry them. */
export class KeyStore {
  private keys: Record<string, string> = {};
  constructor(readonly file?: string) {
    if (file && existsSync(file)) {
      const d = JSON.parse(readFileSync(file, "utf8")) as { keys?: Record<string, unknown> };
      for (const [k, v] of Object.entries(d.keys ?? {})) if (typeof v === "string") this.keys[k] = v;
    }
  }
  get(name: string): string | undefined {
    return this.keys[name];
  }
  set(name: string, value: string | null) {
    if (value) this.keys[name] = value;
    else delete this.keys[name];
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ keys: this.keys }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
  /** What the page may show: whether a key is set, and its last 4 characters. */
  masked(name: string) {
    const k = this.keys[name];
    return k ? { set: true, ends: k.slice(-4) } : { set: false, ends: null };
  }
}

interface Addr {
  hash?: string;
}
interface BsTx {
  hash?: string;
  timestamp?: string;
  from?: Addr | null;
  to?: Addr | null;
  value?: string;
  fee?: { value?: string | null } | null;
  status?: string | null;
  method?: string | null;
}
interface BsTransfer {
  transaction_hash?: string;
  timestamp?: string | null;
  from?: Addr | null;
  to?: Addr | null;
  total?: { value?: string | null; decimals?: string | null } | null;
  token?: { symbol?: string | null; decimals?: string | null; type?: string | null } | null;
  log_index?: number;
}
interface Page<T> {
  items?: T[];
  next_page_params?: Record<string, string | number | null> | null;
}

export interface Leg {
  asset: string;
  amount: string;
}
export interface ChainTx {
  date: string;
  txHash: string;
  description: string;
  sent?: Leg;
  received?: Leg;
  fee?: Leg;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const intStr = (v: unknown): v is string => typeof v === "string" && /^\d+$/.test(v);
const SYMBOL = /^[A-Za-z0-9.$_-]{1,20}$/;

async function pages<T>(f: Fetch, url: string, apiKey: string, pause: number): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let params: Record<string, string> = {};
  for (let n = 0; n < MAX_PAGES; n++) {
    const q = new URLSearchParams({ ...params, apikey: apiKey });
    let res: Response;
    try {
      res = await f(`${url}?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new Error(`Could not reach api.blockscout.com (${(e as Error).message}). Check the internet connection.`);
    }
    if (res.status === 401 || res.status === 403) throw new Error("Blockscout refused the API key. Check it in Settings → API keys.");
    if (res.status === 404) throw new Error("Blockscout doesn't have this network or address.");
    if (res.status === 429) throw new Error("Blockscout's request limit was reached. Wait a minute and try again.");
    if (!res.ok) throw new Error(`api.blockscout.com answered ${res.status}`);
    const page = (await res.json()) as Page<T>;
    if (!Array.isArray(page.items)) throw new Error("Blockscout sent an answer the app doesn't understand");
    items.push(...page.items);
    if (!page.next_page_params) return { items, truncated: false };
    params = Object.fromEntries(Object.entries(page.next_page_params).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)]));
    if (pause) await sleep(pause);
  }
  return { items, truncated: true };
}

/** Reads a wallet's history and turns it into transactions (one per leg beyond the first pair). */
export async function evmHistory(f: Fetch, network: string, address: string, apiKey: string, opts: { pause?: number } = {}) {
  const rpc = EVM_RPC[network];
  if (!rpc) throw new Error(`Importing history isn't available for ${network}`);
  const me = address.toLowerCase();
  const base = `${BLOCKSCOUT}/${rpc.chainId}/api/v2/addresses/${address}`;
  const pause = opts.pause ?? PAUSE_MS;
  const txs = await pages<BsTx>(f, `${base}/transactions`, apiKey, pause);
  const transfers = await pages<BsTransfer>(f, `${base}/token-transfers`, apiKey, pause);

  const byHash = new Map<string, { date: string; outs: Leg[]; ins: Leg[]; fee?: Leg; method?: string; failed?: boolean }>();
  const entry = (hash: string, date: string) => {
    let e = byHash.get(hash);
    if (!e) byHash.set(hash, (e = { date, outs: [], ins: [] }));
    return e;
  };
  let skipped = 0;

  for (const t of txs.items) {
    if (!t.hash || !t.timestamp || Number.isNaN(Date.parse(t.timestamp))) continue;
    const from = t.from?.hash?.toLowerCase();
    const to = t.to?.hash?.toLowerCase();
    const e = entry(t.hash, t.timestamp);
    e.method = t.method ?? undefined;
    e.failed = t.status === "error";
    if (from === me && intStr(t.fee?.value) && BigInt(t.fee!.value!) > 0n) e.fee = { asset: rpc.symbol, amount: fromUnits(BigInt(t.fee!.value!), 18) };
    if (e.failed || !intStr(t.value) || BigInt(t.value) === 0n || from === to) continue;
    const leg = { asset: rpc.symbol, amount: fromUnits(BigInt(t.value), 18) };
    if (from === me) e.outs.push(leg);
    else if (to === me) e.ins.push(leg);
  }
  for (const t of transfers.items) {
    if (!t.transaction_hash || !t.timestamp || Number.isNaN(Date.parse(t.timestamp))) continue;
    if (t.token?.type && t.token.type !== "ERC-20") continue;
    const symbol = t.token?.symbol?.trim() ?? "";
    const decimals = t.total?.decimals ?? t.token?.decimals;
    // Tokens with odd names (often spam) or without decimals are left out and counted.
    if (!SYMBOL.test(symbol) || !intStr(decimals) || Number(decimals) > 36 || !intStr(t.total?.value)) {
      skipped++;
      continue;
    }
    if (BigInt(t.total!.value!) === 0n) continue;
    const from = t.from?.hash?.toLowerCase();
    const to = t.to?.hash?.toLowerCase();
    if (from === to) continue;
    const e = entry(t.transaction_hash, t.timestamp);
    if (e.failed) continue;
    const leg = { asset: symbol.toUpperCase(), amount: fromUnits(BigInt(t.total!.value!), Number(decimals)) };
    if (from === me) e.outs.push(leg);
    else if (to === me) e.ins.push(leg);
  }

  const out: ChainTx[] = [];
  for (const [hash, e] of [...byHash].sort((a, b) => a[1].date.localeCompare(b[1].date))) {
    const what = e.failed ? "Failed transaction (fee only)" : e.method ? `On-chain: ${e.method}` : "On-chain transaction";
    const first: ChainTx = { date: new Date(e.date).toISOString(), txHash: hash, description: what, sent: e.outs[0], received: e.ins[0], fee: e.fee };
    if (first.sent || first.received || first.fee) out.push(first);
    // Further legs of the same transaction (e.g. a swap paying out two tokens) get their own records.
    const rest = [...e.outs.slice(1).map((l) => ({ sent: l })), ...e.ins.slice(1).map((l) => ({ received: l }))];
    rest.forEach((r, i) => out.push({ date: first.date, txHash: `${hash}:${i + 2}`, description: `${what} (part ${i + 2})`, ...r }));
  }
  for (const r of out) for (const k of ["sent", "received", "fee"] as const) if (!r[k]) delete r[k];
  return { transactions: out, read: { transactions: txs.items.length, tokenTransfers: transfers.items.length }, truncated: txs.truncated || transfers.truncated, skippedTokens: skipped };
}
