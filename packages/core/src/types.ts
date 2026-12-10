import type { Decimal } from "./decimal.js";

/** A ticker such as "BTC", "ETH" or a fiat code such as "USD". */
export type Asset = string;

export interface Amount {
  asset: Asset;
  amount: Decimal;
}

/**
 * Optional labels that change how a transaction is treated.
 * Labels follow common crypto tax conventions; unlabeled movements fall back to defaults.
 */
export type TxLabel =
  | "income" // generic crypto income
  | "staking"
  | "mining"
  | "airdrop"
  | "interest"
  | "gift_in" // received as a gift: inherits zero basis unless value given
  | "gift_out" // given away: removed at cost, expensed
  | "lost" // lost or stolen: removed at cost, expensed
  | "cost" // payment for goods or services: disposal at market value + expense
  | "internal_transfer"; // move between own wallets (set by transfer matching)

/**
 * The normalized transaction every importer produces. One row may send, receive and pay a fee.
 * Classification (trade, transfer, income, ...) is derived from which legs are present.
 */
export interface Transaction {
  id: string;
  timestamp: Date;
  /** Wallet or exchange account the transaction belongs to. */
  wallet: string;
  sent?: Amount;
  received?: Amount;
  fee?: Amount;
  /** For transfers between own wallets: destination wallet of the received leg. */
  toWallet?: string;
  /** Fair market value of the transaction in the base currency, if known (overrides price lookup). */
  value?: Decimal;
  label?: TxLabel;
  description?: string;
  txHash?: string;
}

export type TxKind =
  | "buy" // fiat -> crypto
  | "sell" // crypto -> fiat
  | "trade" // crypto -> crypto
  | "deposit" // crypto in, unmatched
  | "withdrawal" // crypto out, unmatched
  | "fiat_deposit"
  | "fiat_withdrawal"
  | "income"
  | "transfer"
  | "gift_out"
  | "lost"
  | "cost"
  | "fee_only";

export type CostBasisMethod = "FIFO" | "LIFO" | "HIFO";

export interface Lot {
  id: string;
  asset: Asset;
  wallet: string;
  /** Remaining quantity in the lot. */
  amount: Decimal;
  /** Remaining total cost basis, in base currency. */
  costBasis: Decimal;
  acquiredAt: Date;
  sourceTxId: string;
}

export interface Disposal {
  txId: string;
  asset: Asset;
  wallet: string;
  amount: Decimal;
  proceeds: Decimal;
  costBasis: Decimal;
  gain: Decimal;
  acquiredAt: Date;
  disposedAt: Date;
  term: "short" | "long";
  lotId: string;
  /** True when there were not enough lots and a zero-cost shortfall lot was assumed. */
  missingBasis: boolean;
}

export interface IncomeEvent {
  txId: string;
  asset: Asset;
  wallet: string;
  amount: Decimal;
  value: Decimal;
  label: TxLabel;
  timestamp: Date;
}

export interface JournalLine {
  account: string;
  debit: Decimal;
  credit: Decimal;
  /** For digital-asset and cash lines: the asset and signed quantity moved (+ in, - out). */
  asset?: Asset;
  quantity?: Decimal;
  memo?: string;
}

export interface JournalEntry {
  id: string;
  txId: string;
  date: Date;
  kind: TxKind;
  description: string;
  lines: JournalLine[];
}

export interface Warning {
  txId: string;
  code: "MISSING_PRICE" | "MISSING_BASIS" | "UNBALANCED" | "UNSUPPORTED";
  message: string;
}

/** Returns the base-currency price of one unit of `asset` at `at`, or undefined when unknown. */
export type PriceLookup = (asset: Asset, at: Date) => Decimal | undefined;

export interface LedgerConfig {
  baseCurrency: Asset;
  method: CostBasisMethod;
  /** "wallet": each wallet has its own lot pool. "universal": one pool per asset across wallets. */
  pooling: "wallet" | "universal";
  /** Days held after which a gain is long-term. US: 365. */
  longTermDays?: number;
  /** Rounding precision (decimal places) for base-currency values in output. */
  fiatDecimals?: number;
}
