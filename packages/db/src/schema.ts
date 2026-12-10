import { relations } from "drizzle-orm";
import { index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Postgres schema for the subledger. Quantities and money are NUMERIC (never float).
 * Transactions are the source of truth; lots, disposals and journal entries are produced by
 * a calculation run and stored per run so past reports stay reproducible.
 */

const qty = (name: string) => numeric(name, { precision: 38, scale: 18 });
const money = (name: string) => numeric(name, { precision: 28, scale: 8 });

export const costBasisMethod = pgEnum("cost_basis_method", ["FIFO", "LIFO", "HIFO"]);
export const pooling = pgEnum("pooling", ["wallet", "universal"]);

/** A legal entity (business or client) whose books are kept. */
export const entities = pgTable("entities", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  baseCurrency: text("base_currency").notNull().default("USD"),
  method: costBasisMethod("method").notNull().default("FIFO"),
  pooling: pooling("pooling").notNull().default("wallet"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An exchange account or on-chain wallet belonging to an entity. */
export const wallets = pgTable(
  "wallets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityId: uuid("entity_id").notNull().references(() => entities.id),
    name: text("name").notNull(),
    kind: text("kind").notNull(), // "exchange" | "evm" | "bitcoin" | "manual"
    address: text("address"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("wallets_entity_name").on(t.entityId, t.name)],
);

/** A file or API sync that produced transactions, kept for audit and re-import. */
export const imports = pgTable("imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  walletId: uuid("wallet_id").notNull().references(() => wallets.id),
  source: text("source").notNull(), // "generic_csv", "coinbase_csv", "etherscan", ...
  fileName: text("file_name"),
  rowCount: integer("row_count"),
  issues: jsonb("issues"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityId: uuid("entity_id").notNull().references(() => entities.id),
    walletId: uuid("wallet_id").notNull().references(() => wallets.id),
    toWalletId: uuid("to_wallet_id").references(() => wallets.id),
    importId: uuid("import_id").references(() => imports.id),
    externalId: text("external_id"), // id from the source, for de-duplication
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    sentAsset: text("sent_asset"),
    sentAmount: qty("sent_amount"),
    receivedAsset: text("received_asset"),
    receivedAmount: qty("received_amount"),
    feeAsset: text("fee_asset"),
    feeAmount: qty("fee_amount"),
    value: money("value"),
    label: text("label"),
    description: text("description"),
    txHash: text("tx_hash"),
    ignored: timestamp("ignored_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("transactions_entity_time").on(t.entityId, t.timestamp),
    uniqueIndex("transactions_wallet_external").on(t.walletId, t.externalId),
  ],
);

export const prices = pgTable(
  "prices",
  {
    asset: text("asset").notNull(),
    currency: text("currency").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    price: money("price").notNull(),
    source: text("source").notNull(),
  },
  (t) => [uniqueIndex("prices_asset_currency_at").on(t.asset, t.currency, t.at)],
);

/** One execution of the ledger engine with a given configuration. */
export const calcRuns = pgTable("calc_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityId: uuid("entity_id").notNull().references(() => entities.id),
  method: costBasisMethod("method").notNull(),
  pooling: pooling("pooling").notNull(),
  baseCurrency: text("base_currency").notNull(),
  warnings: jsonb("warnings"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const disposals = pgTable("disposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().references(() => calcRuns.id, { onDelete: "cascade" }),
  transactionId: uuid("transaction_id").notNull().references(() => transactions.id),
  asset: text("asset").notNull(),
  amount: qty("amount").notNull(),
  proceeds: money("proceeds").notNull(),
  costBasis: money("cost_basis").notNull(),
  gain: money("gain").notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull(),
  disposedAt: timestamp("disposed_at", { withTimezone: true }).notNull(),
  term: text("term").notNull(),
});

export const journalEntries = pgTable("journal_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  runId: uuid("run_id").notNull().references(() => calcRuns.id, { onDelete: "cascade" }),
  transactionId: uuid("transaction_id").notNull().references(() => transactions.id),
  date: timestamp("date", { withTimezone: true }).notNull(),
  kind: text("kind").notNull(),
  description: text("description"),
});

export const journalLines = pgTable("journal_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  entryId: uuid("entry_id").notNull().references(() => journalEntries.id, { onDelete: "cascade" }),
  account: text("account").notNull(),
  debit: money("debit").notNull().default("0"),
  credit: money("credit").notNull().default("0"),
  asset: text("asset"),
  quantity: qty("quantity"),
  memo: text("memo"),
});

export const entityRelations = relations(entities, ({ many }) => ({ wallets: many(wallets), transactions: many(transactions) }));
export const journalEntryRelations = relations(journalEntries, ({ many }) => ({ lines: many(journalLines) }));
export const journalLineRelations = relations(journalLines, ({ one }) => ({
  entry: one(journalEntries, { fields: [journalLines.entryId], references: [journalEntries.id] }),
}));
