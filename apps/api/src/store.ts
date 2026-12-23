import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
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
  source: "csv" | "manual" | "chain";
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
  user?: string;
  /** SHA-256 of the previous entry's hash plus this entry: editing or removing an entry breaks the chain. */
  hash?: string;
}
export const BALANCE_SOURCES = ["Custodian statement", "Exchange statement", "Bank statement", "Block explorer", "Node query", "Other"] as const;
export interface ExternalBalance {
  id: string;
  asset: string;
  /** Wallet name, or "" for the asset across all wallets. */
  wallet: string;
  quantity: string;
  asOf: string; // YYYY-MM-DD, end of that UTC day
  source: (typeof BALANCE_SOURCES)[number];
  evidence: string;
  recordedAt: string;
}
export interface ReconResult {
  asset: string;
  wallet: string;
  asOf: string;
  internal: string;
  external: string;
  diff: string;
  pct: string | null;
  source: string;
  evidence: string;
  status: "MATCHED" | "DIFFERENCE" | "LEDGER_SHORTFALL";
  severity: "none" | "low" | "high";
}
export interface ReconRun {
  at: string;
  cutoff: string | null;
  basis: string;
  results: ReconResult[];
}
export interface Snapshot {
  id: string;
  at: string;
  label: string;
  hash: string;
  counts: Record<string, number>;
}
export interface DbLogEntry {
  at: string;
  action: string;
  details: string;
}
export const DEFI_KINDS = ["supplied", "collateral", "borrowed", "lp", "staked", "reward", "none"] as const;
export interface DefiLine {
  id: string;
  wallet: string;
  protocol: string;
  market: string;
  kind: (typeof DEFI_KINDS)[number];
  asset: string;
  quantity: string;
  asOf: string; // YYYY-MM-DD
  source: string;
  evidence: string;
  batch: string;
}
export interface DefiImport {
  batch: string;
  at: string;
  file: string;
  lines: number;
  dates: string[];
}
/** A balance read from a network's public API for one wallet and token. */
export interface WalletBalance {
  wallet: string;
  asset: string;
  quantity: string;
  at: string;
  source: string;
}
/** A token contract seen in a wallet's imported history, so Balance check can read its balance too. */
export interface TokenContract {
  network: string;
  symbol: string;
  address: string;
}
/** A token transfer kept out of the books because the token looks fake or spammy (see spam.ts). */
export interface SpamTransfer {
  id: string;
  wallet: string;
  network: string;
  date: string;
  txHash: string;
  direction: "in" | "out";
  asset: string;
  amount: string;
  contract: string;
  tokenName: string;
  reason: string;
  foundAt: string;
}
/** A token contract the user marked as "not spam": imports and balances always accept it. */
export interface TrustedToken {
  network: string;
  address: string;
  symbol: string;
}
/** The places "Get prices" can fetch daily prices from. */
export const PRICE_SOURCES = ["coinbase", "coinmarketcap", "defillama"] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];
export interface Settings {
  method: "FIFO" | "LIFO" | "HIFO";
  pooling: "wallet" | "universal";
  baseCurrency: string;
  jurisdiction: string;
  /** Tax year shown by default; null = the latest year with a disposal. */
  taxYear: number | null;
  /** A recorded price counts for a transaction up to this many days after its date (0-7). */
  priceMatchDays: number;
  /** A recorded price older than this many days is flagged as stale on the Prices page. */
  priceStaleDays: number;
  /** Reconciliation: a difference up to this many units counts as matched. */
  reconTolerance: string;
  /** Where "Get prices" fetches daily prices from. */
  priceSource: PriceSource;
  /** Fetch new EVM transactions when the app opens; on unless set to false. */
  autoFetch?: boolean;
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
  extBalances: ExternalBalance[];
  recon: ReconRun | null;
  snapshots: Snapshot[];
  dbLog: DbLogEntry[];
  defi: DefiLine[];
  defiImports: DefiImport[];
  walletBalances: WalletBalance[];
  tokenContracts: TokenContract[];
  spam: SpamTransfer[];
  trustedTokens: TrustedToken[];
  /**
   * Per wallet id: the moment up to which its history was read, so new transactions can be fetched
   * from there. null = the wallet's address changed, so its history must be imported again first.
   */
  historyRead: Record<string, string | null>;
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

const DEFAULT_SETTINGS = (): Settings => ({
  method: "FIFO",
  pooling: "wallet",
  baseCurrency: "USD",
  jurisdiction: "US",
  taxYear: null,
  priceMatchDays: 1,
  priceStaleDays: 30,
  reconTolerance: "0.00000001",
  priceSource: "coinbase",
});

export const SettingsInput = z.object({
  method: z.enum(["FIFO", "LIFO", "HIFO"]),
  pooling: z.enum(["wallet", "universal"]),
  taxYear: z.number().int().min(2009).max(2100).nullable(),
  priceMatchDays: z.number().int().min(0).max(7),
  priceStaleDays: z.number().int().min(1).max(3650),
  reconTolerance: decimalString,
  priceSource: z.enum(PRICE_SOURCES).optional(),
  autoFetch: z.boolean().optional(),
});

export const ExternalBalanceInput = z.object({
  asset: z.string().trim().min(1, "Asset is required").max(20).transform((x) => x.toUpperCase()),
  wallet: z.string().trim().max(80).default(""),
  quantity: z.string().trim().regex(/^-?\d+(\.\d+)?$/, "Quantity must be a number"),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "As of must be a date"),
  source: z.enum(BALANCE_SOURCES),
  evidence: z.string().trim().max(500).default(""),
});

/**
 * Checks a whole books file (on load and on restore). Anything that is shown, used in maths or
 * used as a key is checked; a file that fails is refused as a whole, never loaded in part.
 */
const iso = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), "invalid date");
export const BooksSchema = z.object({
  version: z.literal(1),
  wallets: z.array(WalletInput.extend({ id: z.string().min(1), accountId: z.string(), createdAt: iso })),
  transactions: z.array(
    z.object({
      id: z.string().min(1), date: iso, wallet: z.string().min(1), sent: amount.optional(), received: amount.optional(), fee: amount.optional(),
      value: decimalString.optional(), label: z.enum(TX_LABELS).optional(), description: z.string().max(500).optional(), txHash: z.string().max(200).optional(),
      category: z.string().max(20).optional(), contactId: z.string().max(60).optional(), source: z.enum(["csv", "manual", "chain"]), batch: z.string().optional(),
      createdAt: iso, updatedAt: iso,
    }),
  ),
  contacts: z.array(ContactInput.extend({ id: z.string().min(1), contactId: z.string() })),
  accounts: z.array(AccountInput.extend({ id: z.string().min(1) })),
  prices: z.array(z.object({ asset: z.string().min(1).max(20), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), price: decimalString, source: z.string().max(80) })),
  settings: SettingsInput.extend({ baseCurrency: z.string(), jurisdiction: z.string() }),
  audit: z.array(z.object({ at: iso, action: z.string(), entity: z.string(), details: z.string(), user: z.string().optional(), hash: z.string().optional() })),
  extBalances: z.array(ExternalBalanceInput.extend({ id: z.string().min(1), recordedAt: iso })),
  recon: z.any().nullable(),
  snapshots: z.array(z.object({ id: z.string(), at: iso, label: z.string().max(120), hash: z.string(), counts: z.record(z.string(), z.number()) })),
  dbLog: z.array(z.object({ at: iso, action: z.string(), details: z.string() })),
  defi: z.array(z.object({
    id: z.string().min(1), wallet: z.string().max(80), protocol: z.string().min(1).max(80), market: z.string().max(120), kind: z.enum(DEFI_KINDS),
    asset: z.string().max(20), quantity: z.string().regex(/^\d+(\.\d+)?$/), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), source: z.string().max(200),
    evidence: z.string().max(500), batch: z.string(),
  })),
  defiImports: z.array(z.object({ batch: z.string(), at: iso, file: z.string().max(200), lines: z.number(), dates: z.array(z.string()) })),
  walletBalances: z.array(z.object({ wallet: z.string(), asset: z.string().max(40), quantity: z.string().regex(/^\d+(\.\d+)?$/), at: iso, source: z.string().max(200) })),
  tokenContracts: z.array(z.object({ network: z.string().max(40), symbol: z.string().min(1).max(20), address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) })),
  spam: z.array(z.object({
    id: z.string().min(1), wallet: z.string().max(80), network: z.string().max(40), date: iso, txHash: z.string().max(200), direction: z.enum(["in", "out"]),
    asset: z.string().min(1).max(20), amount: decimalString, contract: z.string().max(42), tokenName: z.string().max(120), reason: z.string().max(200), foundAt: iso,
  })),
  trustedTokens: z.array(z.object({ network: z.string().max(40), address: z.string().regex(/^0x[0-9a-fA-F]{40}$/), symbol: z.string().max(20) })),
  historyRead: z.record(z.string(), iso.nullable()),
});

/** Fills in fields added in later versions, then validates. Throws with the first problem found. */
export function checkBooks(raw: unknown): Books {
  const r = raw as Partial<Books> | null;
  if (!r || typeof r !== "object") throw new Error("Not a books file");
  const merged = { ...emptyBooks(), ...r, settings: { ...DEFAULT_SETTINGS(), ...r.settings } };
  const res = BooksSchema.safeParse(merged);
  if (!res.success) {
    const i = res.error.issues[0]!;
    throw new Error(`Books file is not valid at ${i.path.join(".") || "(top)"}: ${i.message}`);
  }
  return merged as Books;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const auditHashBody = (e: AuditEntry) => JSON.stringify([e.at, e.action, e.entity, e.details, e.user ?? ""]);

/** Walks the audit chain; returns the index of the first broken entry, or -1 when intact. */
export function verifyAudit(entries: AuditEntry[]): { firstBroken: number; unhashed: number } {
  let prev = "";
  let unhashed = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (!e.hash) {
      unhashed++;
      continue;
    }
    if (e.hash !== sha256(prev + auditHashBody(e))) return { firstBroken: i, unhashed };
    prev = e.hash;
  }
  return { firstBroken: -1, unhashed };
}

export function emptyBooks(): Books {
  return {
    version: 1,
    wallets: [],
    transactions: [],
    contacts: [],
    accounts: DEFAULT_ACCOUNTS.map(([code, name, group]) => ({ id: newId(), code, name, group })),
    prices: [],
    settings: DEFAULT_SETTINGS(),
    audit: [],
    extBalances: [],
    recon: null,
    snapshots: [],
    dbLog: [],
    defi: [],
    defiImports: [],
    walletBalances: [],
    tokenContracts: [],
    spam: [],
    trustedTokens: [],
    historyRead: {},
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

  /** Saves made since the app started (for the Database page). */
  saves = 0;
  lastSave: string | null = null;
  /** The books before the last restore, while the app runs (the file copy covers restarts). */
  undo: Books | null = null;
  /** Who is signed in, recorded on each audit entry. */
  actor = "local user";

  constructor(readonly file?: string) {
    this.books = emptyBooks();
    if (file && existsSync(file)) {
      // A file that fails the checks stops the app instead of being loaded in part or overwritten.
      this.books = checkBooks(JSON.parse(readFileSync(file, "utf8")));
    }
  }

  audit(action: string, entity: string, details: string) {
    const prev = [...this.books.audit].reverse().find((e) => e.hash)?.hash ?? "";
    const e: AuditEntry = { at: new Date().toISOString(), action, entity, details, user: this.actor };
    e.hash = sha256(prev + auditHashBody(e));
    this.books.audit.push(e);
  }

  log(action: string, details: string) {
    this.books.dbLog.push({ at: new Date().toISOString(), action, details });
    if (this.books.dbLog.length > 500) this.books.dbLog.splice(0, this.books.dbLog.length - 500);
  }

  /** Keeps a copy of the current file next to it (before a restore or a clear) so it can be undone. */
  keepCopy(suffix: string): string | null {
    if (!this.file || !existsSync(this.file)) return null;
    const copy = `${this.file}.${suffix}`;
    writeFileSync(copy, readFileSync(this.file));
    return copy;
  }

  renameCopy(from: string, to: string) {
    if (this.file && existsSync(`${this.file}.${from}`)) renameSync(`${this.file}.${from}`, `${this.file}.${to}`);
  }

  save() {
    this.saves++;
    this.lastSave = new Date().toISOString();
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Write to a temporary file first so a crash never leaves half a file.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.books, null, 2));
    renameSync(tmp, this.file);
  }
}
