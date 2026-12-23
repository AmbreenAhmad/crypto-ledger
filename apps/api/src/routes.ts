import { looksLikeAddress } from "./live.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { toCsv } from "@cryptoledger/core";
import { parseGenericCsv, parsePriceRows } from "@cryptoledger/importers";
import { closeStrip, dashboard, transactionRows } from "./books.js";
import {
  balanceReport,
  balanceSheet,
  categorizedReport,
  dataFilter,
  journalPage,
  journalReport,
  parseRange,
  parseScope,
  processedDataReport,
  profitAndLoss,
  rawDataReport,
  reportCsv,
  taxEngine,
  trialBalanceLedger,
} from "./reports.js";
import {
  ACCOUNT_GROUPS,
  AccountInput,
  ContactInput,
  NETWORKS,
  TX_LABELS,
  TxInput,
  WALLET_TYPES,
  WalletInput,
  fromEngineTx,
  newId,
  nextCode,
  type BookStore,
  type StoredTx,
  type Wallet,
} from "./store.js";

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
const notFound = (what: string) => new HttpError(404, `${what} not found`);

/** JSON routes under /api used by the app pages. Every change is saved and written to the audit trail. */
export function registerBookRoutes(app: FastifyInstance, store: BookStore, samples: { tx: string; prices: string }) {
  const B = () => store.books;
  const done = <T>(v: T) => {
    store.save();
    return v;
  };
  const Id = z.object({ id: z.string() });

  const ensureWallet = (name: string) => {
    if (B().wallets.some((w) => w.name === name)) return;
    B().wallets.push({
      ...WalletInput.parse({ name }),
      id: newId(),
      accountId: nextCode("ACC", B().wallets.map((w) => w.accountId)),
      createdAt: new Date().toISOString(),
    });
    store.audit("create", "wallet", `Added connection "${name}" (from an import)`);
  };

  // ---- State shared by every page ----
  app.get("/api/state", async () => {
    const b = B();
    return {
      settings: b.settings,
      wallets: b.wallets,
      contacts: b.contacts,
      accounts: [...b.accounts].sort((x, y) => x.code.localeCompare(y.code)),
      options: { walletTypes: WALLET_TYPES, networks: NETWORKS, labels: TX_LABELS, accountGroups: ACCOUNT_GROUPS },
      leftToClose: closeStrip(transactionRows(b), b),
      counts: { transactions: b.transactions.length, prices: b.prices.length, audit: b.audit.length },
    };
  });

  app.get("/api/dashboard", async () => dashboard(B()));

  // ---- Wallet/Bank Connection ----
  // An address typed into the Name box (and none in Address) is used as the address.
  const withAddress = <T extends { name: string; network: string; address: string }>(input: T): T =>
    !input.address && looksLikeAddress(input.network, input.name) ? { ...input, address: input.name.trim() } : input;
  app.post("/api/wallets", async (req) => {
    const input = withAddress(WalletInput.parse(req.body));
    if (B().wallets.some((w) => w.name.toLowerCase() === input.name.toLowerCase()))
      throw new HttpError(409, `A connection named "${input.name}" already exists`);
    const w: Wallet = {
      ...input,
      id: newId(),
      accountId: nextCode("ACC", B().wallets.map((x) => x.accountId)),
      createdAt: new Date().toISOString(),
    };
    B().wallets.push(w);
    store.audit("create", "wallet", `Added connection "${w.name}" (${w.type}, ${w.network})`);
    return done(w);
  });
  app.put("/api/wallets/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const w = B().wallets.find((x) => x.id === id);
    if (!w) throw notFound("Connection");
    const input = withAddress(WalletInput.parse(req.body));
    if (B().wallets.some((x) => x.id !== id && x.name.toLowerCase() === input.name.toLowerCase()))
      throw new HttpError(409, `A connection named "${input.name}" already exists`);
    if (input.name !== w.name) for (const t of [...B().transactions, ...B().spam]) if (t.wallet === w.name) t.wallet = input.name;
    store.audit("update", "wallet", `Edited connection "${w.name}"${input.name !== w.name ? ` (renamed to "${input.name}")` : ""}`);
    // Another address has another history: it is imported once by hand before new transactions are fetched.
    if (input.address.toLowerCase() !== w.address.toLowerCase() || input.network !== w.network) B().historyRead[id] = null;
    Object.assign(w, input);
    return done(w);
  });
  app.delete("/api/wallets/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const w = B().wallets.find((x) => x.id === id);
    if (!w) throw notFound("Connection");
    // A wallet's transactions are always deleted first, then the wallet itself.
    const own = B().transactions.filter((t) => t.wallet === w.name).length;
    B().transactions = B().transactions.filter((t) => t.wallet !== w.name);
    B().spam = B().spam.filter((t) => t.wallet !== w.name);
    if (own) store.audit("delete", "transaction", `Deleted ${own} transactions of "${w.name}" (wallet being deleted)`);
    B().wallets = B().wallets.filter((x) => x.id !== id);
    delete B().historyRead[id];
    store.audit("delete", "wallet", `Deleted connection "${w.name}"`);
    return done({ deleted: true, transactionsDeleted: own });
  });

  // ---- Transactions ----
  app.get("/api/transactions", async () => {
    const rows = transactionRows(B());
    return { rows: rows.reverse(), leftToClose: closeStrip(rows, B()) };
  });

  const checkRefs = (t: z.infer<typeof TxInput>) => {
    if (!B().wallets.some((w) => w.name === t.wallet)) throw new HttpError(400, `Unknown wallet "${t.wallet}"`);
    if (t.category && !B().accounts.some((a) => a.code === t.category)) throw new HttpError(400, `Unknown category "${t.category}"`);
    if (t.contactId && !B().contacts.some((c) => c.id === t.contactId)) throw new HttpError(400, "Unknown contact");
  };
  const clean = (t: StoredTx) => {
    for (const k of Object.keys(t) as (keyof StoredTx)[]) if (t[k] === undefined || t[k] === "") delete t[k];
    return t;
  };

  app.post("/api/transactions", async (req) => {
    const input = TxInput.parse(req.body);
    checkRefs(input);
    const now = new Date().toISOString();
    const t = clean({ ...input, date: new Date(input.date).toISOString(), id: newId(), source: "manual", createdAt: now, updatedAt: now });
    B().transactions.push(t);
    store.audit("create", "transaction", `Added a transaction in "${t.wallet}" on ${t.date.slice(0, 10)}`);
    return done(t);
  });
  app.put("/api/transactions/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const i = B().transactions.findIndex((x) => x.id === id);
    if (i < 0) throw notFound("Transaction");
    const input = TxInput.parse(req.body);
    checkRefs(input);
    const old = B().transactions[i]!;
    B().transactions[i] = clean({
      ...input,
      date: new Date(input.date).toISOString(),
      id,
      source: old.source,
      batch: old.batch,
      createdAt: old.createdAt,
      updatedAt: new Date().toISOString(),
    });
    store.audit("update", "transaction", `Edited a transaction in "${input.wallet}" on ${input.date.slice(0, 10)}`);
    return done(B().transactions[i]);
  });

  const Bulk = z.object({
    ids: z.array(z.string()).min(1),
    action: z.enum(["categorize", "contact", "label", "delete"]),
    value: z.string().optional(),
  });
  app.post("/api/transactions/bulk", async (req) => {
    const { ids, action, value } = Bulk.parse(req.body);
    const set = new Set(ids);
    const hit = B().transactions.filter((t) => set.has(t.id));
    if (action === "delete") {
      B().transactions = B().transactions.filter((t) => !set.has(t.id));
      store.audit("delete", "transaction", `Deleted ${hit.length} transactions`);
      return done({ changed: hit.length });
    }
    if (action === "categorize" && value && !B().accounts.some((a) => a.code === value)) throw new HttpError(400, "Unknown category");
    if (action === "contact" && value && !B().contacts.some((c) => c.id === value)) throw new HttpError(400, "Unknown contact");
    if (action === "label" && value && !(TX_LABELS as readonly string[]).includes(value)) throw new HttpError(400, "Unknown label");
    const key = action === "categorize" ? "category" : action === "contact" ? "contactId" : "label";
    for (const t of hit) {
      if (value) (t as Record<string, unknown>)[key] = value;
      else delete t[key];
      t.updatedAt = new Date().toISOString();
    }
    store.audit("update", "transaction", `Set ${key} to "${value ?? "(none)"}" on ${hit.length} transactions`);
    return done({ changed: hit.length });
  });

  const importTransactions = (text: string, wallet?: string) => {
    const r = parseGenericCsv(text, { defaultWallet: wallet, idPrefix: "imp" });
    // All or nothing: a file with any bad row imports nothing, so the books never hold half a file.
    if (r.issues.length) return { imported: 0, issues: r.issues };
    const batch = newId();
    for (const t of r.transactions) {
      ensureWallet(t.wallet);
      B().transactions.push(fromEngineTx(t, "csv", batch));
    }
    store.audit("import", "transaction", `Imported ${r.transactions.length} transactions from a CSV file`);
    return { imported: r.transactions.length, issues: [] };
  };
  const importPrices = (text: string) => {
    const r = parsePriceRows(text);
    if (r.issues.length) return { imported: 0, issues: r.issues };
    for (const p of r.rows) {
      B().prices = B().prices.filter((x) => !(x.asset === p.asset && x.date === p.date));
      B().prices.push({ ...p, source: "CSV import" });
    }
    store.audit("import", "price", `Imported ${r.rows.length} prices from a CSV file`);
    return { imported: r.rows.length, issues: [] };
  };

  app.post("/api/transactions/import", async (req, reply) => {
    const { wallet } = z.object({ wallet: z.string().optional() }).parse(req.query);
    if (typeof req.body !== "string") return reply.status(415).send({ error: "Send the CSV as text/csv" });
    return done(importTransactions(req.body, wallet));
  });
  app.post("/api/prices/import", async (req, reply) => {
    if (typeof req.body !== "string") return reply.status(415).send({ error: "Send the CSV as text/csv" });
    return done(importPrices(req.body));
  });
  app.post("/api/sample", async () => {
    if (B().transactions.length) throw new HttpError(409, "Sample data can only be loaded into empty books");
    const tx = importTransactions(samples.tx);
    const prices = importPrices(samples.prices);
    return done({ transactions: tx.imported, prices: prices.imported });
  });

  app.get("/api/transactions.csv", async (_req, reply) => {
    const rows = transactionRows(B()).reverse();
    const contact = new Map(B().contacts.map((c) => [c.id, c.name]));
    const csv = toCsv(
      ["Date", "Type", "Wallet", "Sent Amount", "Sent Currency", "Received Amount", "Received Currency", "Fee Amount", "Fee Currency",
        "Price", "Value", "Label", "Category", "Contact", "Description", "TxHash", "Source"],
      rows.map((r) => [
        r.date, r.type, r.wallet, r.sent?.amount, r.sent?.asset, r.received?.amount, r.received?.asset, r.fee?.amount, r.fee?.asset,
        r.price, r.value, r.label, r.category, r.contactId ? contact.get(r.contactId) : "", r.description, r.txHash, r.source,
      ]),
    );
    return reply.type("text/csv").header("content-disposition", 'attachment; filename="transactions.csv"').send(csv);
  });

  // ---- Contacts ----
  app.post("/api/contacts", async (req) => {
    const input = ContactInput.parse(req.body);
    const c = { ...input, id: newId(), contactId: nextCode("CON", B().contacts.map((x) => x.contactId)) };
    B().contacts.push(c);
    store.audit("create", "contact", `Added contact "${c.name}"`);
    return done(c);
  });
  app.put("/api/contacts/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const c = B().contacts.find((x) => x.id === id);
    if (!c) throw notFound("Contact");
    Object.assign(c, ContactInput.parse(req.body));
    store.audit("update", "contact", `Edited contact "${c.name}"`);
    return done(c);
  });
  app.delete("/api/contacts/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const c = B().contacts.find((x) => x.id === id);
    if (!c) throw notFound("Contact");
    const used = B().transactions.filter((t) => t.contactId === id).length;
    if (used) throw new HttpError(409, `"${c.name}" is set on ${used} transactions. Clear it from them first.`);
    B().contacts = B().contacts.filter((x) => x.id !== id);
    store.audit("delete", "contact", `Deleted contact "${c.name}"`);
    return done({ deleted: true });
  });

  // ---- Categories (chart of accounts) ----
  app.post("/api/accounts", async (req) => {
    const input = AccountInput.parse(req.body);
    if (B().accounts.some((a) => a.code === input.code)) throw new HttpError(409, `Code ${input.code} is already used`);
    const a = { ...input, id: newId() };
    B().accounts.push(a);
    store.audit("create", "account", `Added account ${a.code} ${a.name}`);
    return done(a);
  });
  app.put("/api/accounts/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const a = B().accounts.find((x) => x.id === id);
    if (!a) throw notFound("Account");
    const input = AccountInput.parse(req.body);
    if (B().accounts.some((x) => x.id !== id && x.code === input.code)) throw new HttpError(409, `Code ${input.code} is already used`);
    if (input.code !== a.code) for (const t of B().transactions) if (t.category === a.code) t.category = input.code;
    store.audit("update", "account", `Edited account ${a.code} ${a.name}`);
    Object.assign(a, input);
    return done(a);
  });
  app.delete("/api/accounts/:id", async (req) => {
    const { id } = Id.parse(req.params);
    const a = B().accounts.find((x) => x.id === id);
    if (!a) throw notFound("Account");
    const used = B().transactions.filter((t) => t.category === a.code).length;
    if (used) throw new HttpError(409, `Account ${a.code} is used by ${used} transactions. Re-categorise them first.`);
    B().accounts = B().accounts.filter((x) => x.id !== id);
    store.audit("delete", "account", `Deleted account ${a.code} ${a.name}`);
    return done({ deleted: true });
  });

  // ---- Reports, Tax Engine, Journal Entries ----
  const ReportQuery = z.object({
    scope: z.string().optional(),
    wallet: z.string().max(80).optional(),
    token: z.string().max(20).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    format: z.enum(["json", "csv"]).default("json"),
  });
  const reports: Record<string, (q: z.infer<typeof ReportQuery>) => unknown> = {
    balance: (q) => balanceReport(B(), parseScope(q.scope), parseRange(B(), q.from, q.to)),
    "balance-sheet": (q) => balanceSheet(B(), parseScope(q.scope), parseRange(B(), undefined, q.asOf ?? q.to).to),
    pnl: (q) => profitAndLoss(B(), parseScope(q.scope), parseRange(B(), q.from, q.to)),
    trial: (q) => trialBalanceLedger(B(), parseScope(q.scope), parseRange(B(), q.from, q.to)),
    journal: (q) => journalReport(B(), parseScope(q.scope), parseRange(B(), q.from, q.to)),
    categories: () => categorizedReport(B()),
    "raw-data": (q) => rawDataReport(B(), dataFilter(q.scope, q.wallet, q.token), parseRange(B(), q.from, q.to)),
    "processed-data": (q) => processedDataReport(B(), dataFilter(q.scope, q.wallet, q.token), parseRange(B(), q.from, q.to)),
  };
  const sendCsv = (reply: import("fastify").FastifyReply, name: string, csv: string) =>
    reply.type("text/csv").header("content-disposition", `attachment; filename="${name}.csv"`).send(csv);

  app.get<{ Params: { name: string } }>("/api/reports/:name", async (req, reply) => {
    const fn = reports[req.params.name];
    if (!fn) throw notFound("Report");
    const q = ReportQuery.parse(req.query);
    const data = fn(q);
    if (q.format === "csv") return sendCsv(reply, req.params.name, reportCsv(req.params.name, data)!);
    return data;
  });

  const TaxQuery = z.object({
    method: z.enum(["FIFO", "LIFO", "HIFO"]).optional(),
    year: z.coerce.number().int().min(2009).max(2100).optional(),
    csv: z.enum(["disposals", "lots"]).optional(),
  });
  app.get("/api/tax", async (req, reply) => {
    const q = TaxQuery.parse(req.query);
    const data = taxEngine(B(), q.method ?? B().settings.method, q.year ?? B().settings.taxYear ?? undefined);
    if (q.csv) return sendCsv(reply, `${q.csv}-${data.year}-${data.method}`, reportCsv(q.csv, data)!);
    return data;
  });

  app.get("/api/journal", async () => journalPage(B()));
}
