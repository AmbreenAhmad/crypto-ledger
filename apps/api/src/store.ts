import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { d, type Transaction, type TxLabel } from "@cryptoledger/core";

/**
 * The books: everything the user enters or imports. Saved as one JSON file so data survives a
 * restart; amounts are kept as decimal strings so nothing is lost to floating point.
 */

export const WALLET_TYPES = ["hot", "cold", "exchange", "bank", "custodian"] as const;
export const NETWORKS = [
  "Stellar", "Bitcoin", "Ethereum", "Base", "Arbitrum One", "Optimism", "Polygon PoS", "BNB Smart Chain",
  "Avalanche C-Chain", "Solana", "Tron", "XRP Ledger", "Cardano", "Cosmos Hub", "Polkadot", "NEAR", "Sui",
  "Aptos", "TON", "Algorand", "Hedera", "Litecoin", "Dogecoin", "Other network",
  "Multi-chain (exchange or custodian)", "Bank account",
] as const;
export const ACCOUNT_GROUPS = ["Assets", "Liabilities", "Equity", "Revenue", "Expenses"] as const;
export const TX_LABELS = [
  "income", "staking", "mining", "airdrop", "interest", "gift_in", "gift_out", "lost", "cost", "internal_transfer",
] as const satisfies readonly TxLabel[];

const decimalString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d+)?$/, "Use a plain positive number such as 12.5");
const amount = z.object({ asset: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()), amount: decimalString });

export const WalletInput = z.object({
  name: z.string().trim().min(1, "Connection Name is required").max(80),
  type: z.enum(WALLET_TYPES).default("hot"),
  network: z.enum(NETWORKS).default("Other network"),
  address: z.string().trim().max(200).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#ff69b4"),
});
export const ContactInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid email")]).default(""),
  notes: z.string().trim().max(500).default(""),
});
export const AccountInput = z.object({
  code: z.string().trim().regex(/^\d{3,6}$/, "Code is 3 to 6 digits"),
  name: z.string().trim().min(1, "Account Name is required").max(120),
  group: z.enum(ACCOUNT_GROUPS),
});
export const TxInput = z
  .object({
    date: z.string().trim().refine((s) => !Number.isNaN(new Date(s).getTime()), "Enter a valid date and time"),
    wallet: z.string().trim().min(1, "Choose a wallet"),
    sent: amount.optional(),
    received: amount.optional(),
    fee: amount.optional(),
    value: decimalString.optional(),
    label: z.enum(TX_LABELS).optional(),
    description: z.string().trim().max(500).optional(),
    txHash: z.string().trim().max(200).optional(),
    category: z.string().trim().max(20).optional(),
    contactId: z.string().trim().max(60).optional(),
  })
  .refine((t) => t.sent || t.received || t.fee, "Enter a sent, received or fee amount");

export type Wallet = z.infer<typeof WalletInput> & { id: string; accountId: string; createdAt: string };
export type Contact = z.infer<typeof ContactInput> & { id: string; contactId: string };
export type GlAccount = z.infer<typeof AccountInput> & { id: string };
export type StoredTx = z.infer<typeof TxInput> & {
  id: string;
  source: "csv" | "manual";
  batch?: string;
  createdAt: string;
  updatedAt: string;
};
export interface PriceRow {
  asset: string;
  date: string;
  price: string;
  source: string;
}
export interface AuditEntry {
  at: string;
  action: string;
  entity: string;
  details: string;
}
export interface Settings {
  method: "FIFO" | "LIFO" | "HIFO";
  pooling: "wallet" | "universal";
  baseCurrency: string;
  jurisdiction: string;
}
export interface Books {
  version: 1;
  wallets: Wallet[];
  transactions: StoredTx[];
  contacts: Contact[];
  accounts: GlAccount[];
  prices: PriceRow[];
  settings: Settings;
  audit: AuditEntry[];
}

/** Default chart of accounts. Codes match the engine's posting accounts (packages/core/src/accounts.ts). */
export const DEFAULT_ACCOUNTS: [string, string, (typeof ACCOUNT_GROUPS)[number]][] = [
  ["1000", "Cash", "Assets"],
  ["1200", "Digital Assets", "Assets"],
  ["1300", "Receivables", "Assets"],
  ["1900", "Crypto Clearing", "Assets"],
  ["2000", "Accounts Payable", "Liabilities"],
  ["2100", "Crypto Loans Payable", "Liabilities"],
  ["3000", "Owner's Equity", "Equity"],
  ["3900", "Opening Balance Equity", "Equity"],
  ["4000", "Sales Revenue", "Revenue"],
  ["4100", "Crypto Income", "Revenue"],
  ["4200", "Realized Gain/Loss on Digital Assets", "Revenue"],
  ["4300", "Staking Income", "Revenue"],
  ["4400", "Airdrop Income", "Revenue"],
  ["6000", "Operating Expenses", "Expenses"],
  ["6100", "Transaction Fees", "Expenses"],
  ["6200", "Lost and Gifted Digital Assets", "Expenses"],
  ["6300", "Digital Asset Payments", "Expenses"],
  ["6400", "Professional Fees", "Expenses"],
];

export function emptyBooks(): Books {
  return {
    version: 1,
    wallets: [],
    transactions: [],
    contacts: [],
    accounts: DEFAULT_ACCOUNTS.map(([code, name, group]) => ({ id: newId(), code, name, group })),
    prices: [],
    settings: { method: "FIFO", pooling: "wallet", baseCurrency: "USD", jurisdiction: "US" },
    audit: [],
  };
}

export const newId = () => randomUUID();
const pad = (n: number) => String(n).padStart(4, "0");
export const nextCode = (prefix: string, existing: string[]) => {
  const max = existing.reduce((m, c) => Math.max(m, Number(c.replace(/\D/g, "")) || 0), 0);
  return `${prefix}-${pad(max + 1)}`;
};

/** Turns a saved record into the engine's transaction type. */
export function toEngineTx(t: StoredTx): Transaction {
  const leg = (a?: { asset: string; amount: string }) => (a ? { asset: a.asset, amount: d(a.amount) } : undefined);
  return {
    id: t.id,
    timestamp: new Date(t.date),
    wallet: t.wallet,
    sent: leg(t.sent),
    received: leg(t.received),
    fee: leg(t.fee),
    value: t.value ? d(t.value) : undefined,
    label: t.label,
    description: t.description,
    txHash: t.txHash,
  };
}

/** Turns an engine transaction (from a CSV import) into a saved record. */
export function fromEngineTx(t: Transaction, source: StoredTx["source"], batch?: string): StoredTx {
  const leg = (a?: { asset: string; amount: { toString(): string } }) =>
    a ? { asset: a.asset, amount: a.amount.toString() } : undefined;
  const now = new Date().toISOString();
  const rec: StoredTx = {
    id: newId(),
    date: t.timestamp.toISOString(),
    wallet: t.wallet,
    sent: leg(t.sent),
    received: leg(t.received),
    fee: leg(t.fee),
    value: t.value?.toString(),
    label: t.label,
    description: t.description,
    txHash: t.txHash,
    source,
    batch,
    createdAt: now,
    updatedAt: now,
  };
  for (const k of Object.keys(rec) as (keyof StoredTx)[]) if (rec[k] === undefined) delete rec[k];
  return rec;
}

/** Keeps the books in memory and, when given a file path, saves every change to that file. */
export class BookStore {
  books: Books;

  constructor(private readonly file?: string) {
    this.books = emptyBooks();
    if (file && existsSync(file)) {
      const loaded = JSON.parse(readFileSync(file, "utf8")) as Partial<Books>;
      this.books = { ...emptyBooks(), ...loaded, settings: { ...emptyBooks().settings, ...loaded.settings } };
    }
  }

  audit(action: string, entity: string, details: string) {
    this.books.audit.push({ at: new Date().toISOString(), action, entity, details });
  }

  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Write to a temporary file first so a crash never leaves half a file.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.books, null, 2));
    renameSync(tmp, this.file);
  }
}
