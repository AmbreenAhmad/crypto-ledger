import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { EVM_RPC, fromUnits, type Fetch } from "./live.js";
import { spamReason } from "./spam.js";

/**
 * Transaction history for EVM wallets, from Etherscan's API V2 (one free key from etherscan.io
 * covers every network Etherscan's plan allows). Coin transactions, internal coin transfers
 * (from contracts) and ERC-20 token transfers become transactions in the books; NFTs are not read.
 */
export const ETHERSCAN = "https://api.etherscan.io/v2/api";
const PAGE_SIZE = 1000;
const MAX_PAGES = 10; // Etherscan returns at most 10,000 records per list
const PAUSE_MS = 350; // stays under the free plan's request rate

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

interface EsTx {
  hash?: string;
  blockNumber?: string;
  timeStamp?: string;
  from?: string;
  to?: string;
  value?: string;
  gasUsed?: string;
  gasPrice?: string;
  isError?: string;
  functionName?: string;
}
interface EsTokenTx extends EsTx {
  tokenSymbol?: string;
  tokenName?: string;
  tokenDecimal?: string;
  logIndex?: string;
  contractAddress?: string;
}

export interface Leg {
  asset: string;
  amount: string;
}
/** A token transfer left out because the token looks fake or spammy, kept so it can be reviewed. */
export interface SpamLeg {
  date: string;
  txHash: string;
  direction: "in" | "out";
  asset: string;
  amount: string;
  contract: string;
  tokenName: string;
  reason: string;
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

/** Turns Etherscan's text answers into plain messages. */
function etherscanError(result: unknown, network: string): Error {
  const r = typeof result === "string" ? result : "";
  if (/invalid api key/i.test(r)) return new Error("Etherscan refused the API key. Check it in Settings → API keys.");
  if (/not supported for this chain|upgrade your api plan/i.test(r))
    return new Error(`Etherscan's free plan doesn't include ${network}. Import this wallet's history as a CSV, or use a paid Etherscan plan.`);
  if (/rate limit|limit reached/i.test(r)) return new Error("Etherscan's request limit was reached. Wait a minute and try again.");
  return new Error(r ? `Etherscan: ${r}` : "Etherscan sent an answer the app doesn't understand");
}

interface Blocks {
  start: string;
  end: string;
}

/** The block number nearest a time (Etherscan's block lookup); null when it can't be found. */
async function blockAt(f: Fetch, chainId: number, apiKey: string, unix: number, closest: "before" | "after"): Promise<string | null> {
  const q = new URLSearchParams({ chainid: String(chainId), module: "block", action: "getblocknobytime", timestamp: String(unix), closest, apikey: apiKey });
  try {
    const res = await f(`${ETHERSCAN}?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const d = (await res.json()) as { status?: string; result?: unknown };
    return d.status === "1" && intStr(d.result) ? d.result : null;
  } catch {
    return null;
  }
}

/** How many 10,000-record windows one import reads per list before it stops (200,000 records). */
const MAX_WINDOWS = 20;

/**
 * Reads one Etherscan list in full. Etherscan returns at most 10,000 records per query, and spam
 * transfers count towards that limit too, so a busy wallet's newest records used to be cut off
 * (the books then showed less than the blockchain). When a window fills up, the next one starts
 * at the block of the last record read; that block's records are read again in full, so nothing
 * is lost or doubled at the seam.
 */
async function list<T extends { blockNumber?: string }>(f: Fetch, chainId: number, network: string, action: string, address: string, apiKey: string, pause: number, blocks: Blocks): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let start = blocks.start;
  for (let w = 0; w < MAX_WINDOWS; w++) {
    const got = await window<T>(f, chainId, network, action, address, apiKey, pause, { start, end: blocks.end });
    if (!got.full) {
      items.push(...got.items);
      return { items, truncated: false };
    }
    const last = got.items.at(-1)?.blockNumber;
    // Without block numbers (or one block holding 10,000 records) the next window can't move on.
    if (!intStr(last) || last === start) {
      items.push(...got.items);
      return { items, truncated: true };
    }
    items.push(...got.items.filter((t) => t.blockNumber !== last));
    start = last;
    if (pause) await sleep(pause);
  }
  return { items, truncated: true };
}

/** One window of up to 10,000 records, oldest first. `full` means Etherscan may have more. */
async function window<T>(f: Fetch, chainId: number, network: string, action: string, address: string, apiKey: string, pause: number, blocks: Blocks): Promise<{ items: T[]; full: boolean }> {
  const items: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const q = new URLSearchParams({
      chainid: String(chainId), module: "account", action, address,
      startblock: blocks.start, endblock: blocks.end, page: String(page), offset: String(PAGE_SIZE), sort: "asc", apikey: apiKey,
    });
    let res: Response;
    try {
      res = await f(`${ETHERSCAN}?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new Error(`Could not reach api.etherscan.io (${(e as Error).message}). Check the internet connection.`);
    }
    if (!res.ok) throw new Error(`api.etherscan.io answered ${res.status}`);
    const d = (await res.json()) as { status?: string; message?: string; result?: unknown };
    if (d.status !== "1") {
      // "No transactions found" is an empty list, not an error.
      if (Array.isArray(d.result) && d.result.length === 0) return { items, full: false };
      throw etherscanError(d.result, network);
    }
    if (!Array.isArray(d.result)) throw new Error("Etherscan sent an answer the app doesn't understand");
    items.push(...(d.result as T[]));
    if (d.result.length < PAGE_SIZE) return { items, full: false };
    if (pause) await sleep(pause);
  }
  return { items, full: true };
}

export interface HistoryOptions {
  pause?: number;
  /** First day to import (YYYY-MM-DD, UTC), inclusive. */
  from?: string;
  /** Last day to import (YYYY-MM-DD, UTC), inclusive. */
  to?: string;
  /** "network|contract" keys of tokens the user marked as not spam. */
  trusted?: Set<string>;
}

/**
 * Reads a wallet's history and turns it into transactions (one per leg beyond the first pair).
 * With from/to, only transactions dated on those days (UTC) are kept; Etherscan is asked for the
 * matching block range so a long history doesn't use up the 10,000-record limit on other dates.
 */
export async function evmHistory(f: Fetch, network: string, address: string, apiKey: string, opts: HistoryOptions = {}) {
  const rpc = EVM_RPC[network];
  if (!rpc) throw new Error(`Importing history isn't available for ${network}`);
  const me = address.toLowerCase();
  const pause = opts.pause ?? PAUSE_MS;
  const fromMs = opts.from ? Date.parse(`${opts.from}T00:00:00Z`) : -Infinity;
  const toMs = opts.to ? Date.parse(`${opts.to}T00:00:00Z`) + 86_400_000 - 1 : Infinity;
  const blocks: Blocks = { start: "0", end: "9999999999" };
  if (opts.from) {
    blocks.start = (await blockAt(f, rpc.chainId, apiKey, Math.floor(fromMs / 1000), "after")) ?? "0";
    if (pause) await sleep(pause);
  }
  if (opts.to && toMs < Date.now()) {
    blocks.end = (await blockAt(f, rpc.chainId, apiKey, Math.floor(toMs / 1000), "before")) ?? "9999999999";
    if (pause) await sleep(pause);
  }
  const txs = await list<EsTx>(f, rpc.chainId, network, "txlist", address, apiKey, pause, blocks);
  if (pause) await sleep(pause);
  const internal = await list<EsTx>(f, rpc.chainId, network, "txlistinternal", address, apiKey, pause, blocks);
  if (pause) await sleep(pause);
  const tokens = await list<EsTokenTx>(f, rpc.chainId, network, "tokentx", address, apiKey, pause, blocks);

  // Token contracts this wallet moved, so Balance check can read their balances later.
  const contracts = new Map<string, string>();
  const byHash = new Map<string, { date: string; outs: Leg[]; ins: Leg[]; fee?: Leg; method?: string; failed?: boolean }>();
  // Outside the chosen days counts as no date, so the record is left out.
  const dateOf = (t: EsTx) => {
    if (!intStr(t.timeStamp)) return null;
    const ms = Number(t.timeStamp) * 1000;
    return ms >= fromMs && ms <= toMs ? new Date(ms).toISOString() : null;
  };
  const entry = (hash: string, date: string) => {
    let e = byHash.get(hash.toLowerCase());
    if (!e) byHash.set(hash.toLowerCase(), (e = { date, outs: [], ins: [] }));
    return e;
  };
  const coin = (t: EsTx, e: ReturnType<typeof entry>) => {
    const from = t.from?.toLowerCase();
    const to = t.to?.toLowerCase();
    if (!intStr(t.value) || BigInt(t.value) === 0n || from === to) return;
    const leg = { asset: rpc.symbol, amount: fromUnits(BigInt(t.value), 18) };
    if (from === me) e.outs.push(leg);
    else if (to === me) e.ins.push(leg);
  };
  let skipped = 0;
  let zeroValue = 0;
  const spam: SpamLeg[] = [];

  for (const t of txs.items) {
    const date = dateOf(t);
    if (!t.hash || !date) continue;
    const e = entry(t.hash, date);
    e.method = t.functionName ? t.functionName.split("(")[0] : undefined;
    e.failed = t.isError === "1";
    // The fee is gas used × gas price (on rollups, the separate L1 data fee isn't included).
    if (t.from?.toLowerCase() === me && intStr(t.gasUsed) && intStr(t.gasPrice)) {
      const fee = BigInt(t.gasUsed) * BigInt(t.gasPrice);
      if (fee > 0n) e.fee = { asset: rpc.symbol, amount: fromUnits(fee, 18) };
    }
    if (!e.failed) coin(t, e);
  }
  for (const t of internal.items) {
    const date = dateOf(t);
    if (!t.hash || !date || t.isError === "1") continue;
    const e = entry(t.hash, date);
    if (!e.failed) coin(t, e);
  }
  for (const t of tokens.items) {
    const date = dateOf(t);
    if (!t.hash || !date) continue;
    const symbol = t.tokenSymbol?.trim() ?? "";
    // Tokens with odd names (often spam) or without decimals are left out and counted.
    if (!SYMBOL.test(symbol) || !intStr(t.tokenDecimal) || Number(t.tokenDecimal) > 36 || !intStr(t.value)) {
      skipped++;
      continue;
    }
    // Zero-value transfers carry nothing; scammers send them to plant look-alike addresses.
    if (BigInt(t.value) === 0n) {
      zeroValue++;
      continue;
    }
    const from = t.from?.toLowerCase();
    const to = t.to?.toLowerCase();
    if (from === to || (from !== me && to !== me)) continue;
    const leg = { asset: symbol.toUpperCase(), amount: fromUnits(BigInt(t.value), Number(t.tokenDecimal)) };
    const ca = t.contractAddress?.toLowerCase() ?? "";
    // Fake look-alike tokens (e.g. a "USDC" that isn't Circle's contract) are kept aside, not booked.
    const reason = spamReason({ network, symbol, name: t.tokenName, contract: ca }, opts.trusted);
    if (reason) {
      spam.push({ date, txHash: t.hash.toLowerCase(), direction: from === me ? "out" : "in", asset: leg.asset, amount: leg.amount, contract: ca, tokenName: (t.tokenName ?? "").slice(0, 120), reason });
      continue;
    }
    const e = entry(t.hash, date);
    if (e.failed) continue;
    if (from === me) e.outs.push(leg);
    else e.ins.push(leg);
    if (/^0x[0-9a-f]{40}$/.test(ca)) contracts.set(ca, leg.asset);
  }

  const out: ChainTx[] = [];
  for (const [hash, e] of [...byHash].sort((a, b) => a[1].date.localeCompare(b[1].date))) {
    const what = e.failed ? "Failed transaction (fee only)" : e.method ? `On-chain: ${e.method}` : "On-chain transaction";
    const first: ChainTx = { date: e.date, txHash: hash, description: what, sent: e.outs[0], received: e.ins[0], fee: e.fee };
    if (first.sent || first.received || first.fee) out.push(first);
    // Further legs of the same transaction (e.g. a swap paying out two tokens) get their own records.
    const rest = [...e.outs.slice(1).map((l) => ({ sent: l })), ...e.ins.slice(1).map((l) => ({ received: l }))];
    rest.forEach((r, i) => out.push({ date: first.date, txHash: `${hash}:${i + 2}`, description: `${what} (part ${i + 2})`, ...r }));
  }
  for (const r of out) for (const k of ["sent", "received", "fee"] as const) if (!r[k]) delete r[k];
  return {
    transactions: out,
    read: { transactions: txs.items.length, internal: internal.items.length, tokenTransfers: tokens.items.length },
    truncated: txs.truncated || internal.truncated || tokens.truncated,
    skippedTokens: skipped,
    zeroValue,
    spam,
    contracts: [...contracts].map(([address, symbol]) => ({ symbol, address })),
  };
}
