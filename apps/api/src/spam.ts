import { EVM_RPC } from "./live.js";

/**
 * Fake and spam token detection for EVM imports and balances.
 *
 * Scammers deploy their own token contracts named "USDC", "USDT" and so on, and send them to
 * wallets (often from an address that looks like one the owner uses, hoping it gets copied).
 * On the blockchain these transfers look real, so the only safe test is the contract address:
 * a token that uses one of the well-known symbols below counts only when its contract is the
 * official one for that network. Everything else with that symbol is flagged as fake.
 */

/** Official contracts per network, beyond the main ones listed in EVM_RPC (lower case). */
const EXTRA_OFFICIAL: Record<string, Record<string, string[]>> = {
  Ethereum: {
    PYUSD: ["0x6c3ea9036406852006290770bedfcaba0e23a0e8"],
  },
  "Arbitrum One": {
    PYUSD: ["0x46850ad61c2b7d64d08c9c754f45254596696984"],
    // Bridged USDC (USDC.e) from before Circle's native USDC; still real.
    USDC: ["0xff970a61a04b1ca14834a43f5de4533ebddb5cc8"],
    DAI: ["0xda10009cbd5d07dd0cecc66161fc93d7c9000da1"],
    WBTC: ["0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f"],
  },
  Optimism: {
    USDC: ["0x7f5c764cbc14f9669b88837ca1490cca17c31607"],
    USDT: ["0x94b008aa00579c1307b0ef2c499ad98a8ce58e58"],
    DAI: ["0xda10009cbd5d07dd0cecc66161fc93d7c9000da1"],
    WBTC: ["0x68f180fcce6836688e9084f035309e29bf0a2095"],
  },
  "Polygon PoS": {
    USDC: ["0x2791bca1f2de4661ed88a30c99a7a9449aa84174"],
    DAI: ["0x8f3cf7ad23cd3cadbd9735aff958023239c6a063"],
    WETH: ["0x7ceb23fd6bc0add59e62ac25578270cff1b9f619"],
    WBTC: ["0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6"],
  },
  Base: {
    DAI: ["0x50c5725949a6f0c72e6c4a641f24049a917db0cb"],
    USDT: ["0xfde4c96c8593536e31f229ea8f37b2ada2699bb2"],
  },
};

/** Symbols that scammers copy. A token using one of these must have an official contract. */
export const PROTECTED_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "DAI", "WETH", "WBTC"]);

/** network -> symbol -> official contract addresses (lower case). */
export const OFFICIAL: Record<string, Record<string, Set<string>>> = {};
for (const [network, rpc] of Object.entries(EVM_RPC)) {
  const m: Record<string, Set<string>> = {};
  const add = (sym: string, a: string) => (m[sym] ??= new Set()).add(a.toLowerCase());
  for (const t of rpc.tokens) add(t.symbol.toUpperCase(), t.address);
  for (const [sym, list] of Object.entries(EXTRA_OFFICIAL[network] ?? {})) for (const a of list) add(sym, a);
  OFFICIAL[network] = m;
}

/** Words and web addresses that spam tokens put in their name or symbol to lure people to a site. */
const LURE = /(https?:|www\.|t\.me\/|\.(com|io|net|org|xyz|app|site|top|finance|online|club|vip|pro|cc|me|gift|fun|lol)\b|\bclaim|\bvisit\b|\breward|\bairdrop|\bvoucher|\bbonus\b|\bredeem)/i;

export interface TokenInfo {
  network: string;
  symbol: string;
  name?: string;
  contract?: string;
}

/** Why a token looks fake, or null when it looks fine. `trusted` holds "network|contract" keys the user approved. */
export function spamReason(t: TokenInfo, trusted: Set<string> = new Set()): string | null {
  const contract = t.contract?.toLowerCase() ?? "";
  if (contract && trusted.has(`${t.network}|${contract}`)) return null;
  const sym = t.symbol.trim().toUpperCase();
  const native = EVM_RPC[t.network]?.symbol;
  if (PROTECTED_SYMBOLS.has(sym)) {
    const official = OFFICIAL[t.network]?.[sym];
    if (!contract) return `Calls itself ${sym} but the token contract is unknown`;
    if (!official?.has(contract)) return `Fake ${sym}: not the official ${sym} contract on ${t.network}`;
    return null;
  }
  // A token named like the network's own coin (e.g. an "ETH" token on Ethereum) is never the real coin.
  if (native && sym === native) return `Fake ${sym}: the real ${sym} is the network's own coin, not a token`;
  if (LURE.test(t.symbol) || (t.name && LURE.test(t.name))) return "Spam: the token's name advertises a website or a reward";
  return null;
}

export const trustedKeys = (list: { network: string; address: string }[]) => new Set(list.map((c) => `${c.network}|${c.address.toLowerCase()}`));

/**
 * Fake and spam token transfers are also booked as transactions so they show in the books, under
 * their own asset name (e.g. "USDC-SPAM") so they never mix with the real token. They carry no
 * value and are left out of balances, tax, prices and Balance check.
 */
export const SPAM_SUFFIX = "-SPAM";
export const spamAsset = (symbol: string) => `${symbol.trim().toUpperCase().slice(0, 20 - SPAM_SUFFIX.length)}${SPAM_SUFFIX}`;
export const isSpamAsset = (asset: string | undefined | null) => !!asset && asset.endsWith(SPAM_SUFFIX);
type Legs = { sent?: { asset: string } | null; received?: { asset: string } | null; fee?: { asset: string } | null };
export const isSpamTx = (t: Legs) => isSpamAsset(t.sent?.asset) || isSpamAsset(t.received?.asset) || isSpamAsset(t.fee?.asset);
/** The transaction hash a booked spam transfer is saved under: `<hash>:spam:<n>`. */
export const spamHash = (txHash: string, n: number) => `${txHash}:spam:${n}`;
