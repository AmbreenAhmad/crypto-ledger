import type { Asset } from "./types.js";

/** Default chart of accounts for the subledger. Codes can be mapped to a GL on export. */
export const ACCOUNTS = {
  cash: "1000 Cash",
  digitalAssets: "1200 Digital Assets",
  clearing: "1900 Crypto Clearing",
  income: "4100 Crypto Income",
  realizedGain: "4200 Realized Gain/Loss on Digital Assets",
  fees: "6100 Transaction Fees",
  lostGifted: "6200 Lost and Gifted Digital Assets",
  payments: "6300 Digital Asset Payments",
} as const;

export type AccountKey = keyof typeof ACCOUNTS;

/** Sub-account for an asset held in a wallet, e.g. "1200 Digital Assets:BTC:Coinbase". */
export function assetAccount(base: string, asset: Asset, wallet?: string): string {
  return wallet ? `${base}:${asset}:${wallet}` : `${base}:${asset}`;
}

/** The top-level account a sub-account rolls up to. */
export function parentAccount(account: string): string {
  return account.split(":")[0]!;
}
