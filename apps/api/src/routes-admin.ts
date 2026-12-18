import { existsSync, readFileSync, statSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { toCsv } from "@cryptoledger/core";
import { latestPrices, transactionRows } from "./books.js";
import { reconStatus, runRecon } from "./recon.js";
import { isSpamAsset } from "./spam.js";
import {
  BALANCE_SOURCES,
  ExternalBalanceInput,
  SettingsInput,
  TX_LABELS,
  checkBooks,
  emptyBooks,
  newId,
  sha256,
  verifyAudit,
  type BookStore,
  type Books,
} from "./store.js";

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
const DAY = 86_400_000;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date (YYYY-MM-DD)");

/** Routes for Reconciliation, Prices, Audit Trail, Database and Settings. */
export function registerAdminRoutes(app: FastifyInstance, store: BookStore) {
  const B = () => store.books;
  const done = <T>(v: T) => {
    store.save();
    return v;
  };
  const counts = (b: Books) => ({
    wallets: b.wallets.length, transactions: b.transactions.length, contacts: b.contacts.length, accounts: b.accounts.length,
    prices: b.prices.length, extBalances: b.extBalances.length, audit: b.audit.length, snapshots: b.snapshots.length,
  });

  // ---------------- Settings ----------------
  app.put("/api/settings", async (req) => {
    const input = SettingsInput.parse(req.body);
    const before = B().settings;
    const changed = (Object.keys(input) as (keyof typeof input)[]).filter((k) => String(input[k]) !== String(before[k]));
    B().settings = { ...before, ...input };
    if (changed.length) store.audit("update", "settings", `Changed ${changed.map((k) => `${k} to ${input[k] ?? "latest"}`).join(", ")}`);
    return done(B().settings);
  });
  app.get("/api/settings/summary", async () => ({ settings: B().settings, labels: TX_LABELS, counts: counts(B()) }));

  // ---------------- Reconciliation ----------------
  app.get("/api/recon", async () => {
    const b = B();
    const assets = [...new Set(b.transactions.flatMap((t) => [t.sent?.asset, t.received?.asset, t.fee?.asset]).filter((a) => a && !isSpamAsset(a)) as string[])].sort();
    return {
      status: reconStatus(b), run: b.recon, tolerance: b.settings.reconTolerance, sources: BALANCE_SOURCES, assets,
      balances: [...b.extBalances].sort((x, y) => y.asOf.localeCompare(x.asOf) || x.asset.localeCompare(y.asset)),
    };
  });
  app.post("/api/recon/balances", async (req) => {
    const input = ExternalBalanceInput.parse(req.body);
    if (input.wallet && !B().wallets.some((w) => w.name === input.wallet)) throw new HttpError(400, `Unknown wallet "${input.wallet}"`);
    if (new Date(`${input.asOf}T00:00:00Z`).getTime() > Date.now()) throw new HttpError(400, "As of cannot be in the future");
    const rec = { ...input, id: newId(), recordedAt: new Date().toISOString() };
    B().extBalances.push(rec);
    store.audit("create", "external balance", `Recorded ${input.quantity} ${input.asset}${input.wallet ? ` in "${input.wallet}"` : " (all wallets)"} as of ${input.asOf} from ${input.source}`);
    return done(rec);
  });
  app.delete<{ Params: { id: string } }>("/api/recon/balances/:id", async (req) => {
    const b = B().extBalances.find((x) => x.id === req.params.id);
    if (!b) throw new HttpError(404, "Recorded balance not found");
    B().extBalances = B().extBalances.filter((x) => x.id !== b.id);
    store.audit("delete", "external balance", `Removed recorded ${b.quantity} ${b.asset} as of ${b.asOf}`);
    return done({ deleted: true });
  });
  app.post("/api/recon/run", async (req) => {
    const { cutoff } = z.object({ cutoff: Day.nullable().default(null) }).parse(req.body ?? {});
    if (cutoff && new Date(`${cutoff}T00:00:00Z`).getTime() > Date.now()) throw new HttpError(400, "The reconciliation date cannot be in the future");
    const run = runRecon(B(), cutoff);
    B().recon = run;
    const open = run.results.filter((r) => r.status !== "MATCHED").length;
    store.audit("run", "reconciliation", `Ran reconciliation${cutoff ? ` as of ${cutoff}` : ""}: ${run.results.length - open} matched, ${open} not matched`);
    return done(run);
  });

  // ---------------- Prices ----------------
  app.get("/api/prices", async () => {
    const b = B();
    const rows = transactionRows(b);
    const assets = [...new Set([...rows.flatMap((r) => [r.sent?.asset, r.received?.asset, r.fee?.asset]), ...b.prices.map((p) => p.asset)].filter(Boolean) as string[])]
      .filter((a) => a !== b.settings.baseCurrency)
      .sort();
    const latest = latestPrices(b);
    const today = Date.now();
    const tokens = assets.map((asset) => {
      const l = latest.get(asset);
      const age = l ? Math.floor((today - new Date(`${l.date}T00:00:00Z`).getTime()) / DAY) : null;
      return {
        asset, price: l?.price.toString() ?? null, date: l?.date ?? null, ageDays: age,
        status: !l ? "none" : age! > b.settings.priceStaleDays ? "stale" : "ok",
        recorded: b.prices.filter((p) => p.asset === asset).length,
        needed: rows.filter((r) => r.status.priceNeeded && r.asset === asset).length,
      };
    });
    return {
      base: b.settings.baseCurrency, staleDays: b.settings.priceStaleDays, matchDays: b.settings.priceMatchDays, tokens,
      rows: [...b.prices].sort((x, y) => y.date.localeCompare(x.date) || x.asset.localeCompare(y.asset)),
    };
  });
  const PriceInput = z.object({
    asset: z.string().trim().min(1, "Asset is required").max(20).transform((x) => x.toUpperCase()),
    date: Day,
    price: z.string().trim().regex(/^\d+(\.\d+)?$/, "Price must be a positive number"),
    source: z.string().trim().min(1, "Say where the price comes from").max(80),
  });
  app.post("/api/prices", async (req) => {
    const p = PriceInput.parse(req.body);
    if (p.asset === B().settings.baseCurrency) throw new HttpError(400, `${p.asset} is the base currency; its price is always 1`);
    const replaced = B().prices.some((x) => x.asset === p.asset && x.date === p.date);
    B().prices = B().prices.filter((x) => !(x.asset === p.asset && x.date === p.date));
    B().prices.push(p);
    store.audit(replaced ? "update" : "create", "price", `${replaced ? "Replaced" : "Recorded"} ${p.asset} ${p.price} on ${p.date} (${p.source})`);
    return done(p);
  });
  app.delete("/api/prices", async (req) => {
    const { asset, date } = z.object({ asset: z.string(), date: Day }).parse(req.query);
    const had = B().prices.length;
    B().prices = B().prices.filter((x) => !(x.asset === asset && x.date === date));
    if (B().prices.length === had) throw new HttpError(404, "Price not found");
    store.audit("delete", "price", `Removed ${asset} price on ${date}`);
    return done({ deleted: true });
  });
  app.get("/api/prices/missing.csv", async (_req, reply) => {
    const need = new Set<string>();
    for (const r of transactionRows(B())) if (r.status.priceNeeded && r.asset) need.add(`${r.asset},${r.date.slice(0, 10)}`);
    const csv = toCsv(["Asset", "Date", "Price"], [...need].sort().map((k) => [...k.split(","), ""]));
    return reply.type("text/csv").header("content-disposition", 'attachment; filename="missing-prices.csv"').send(csv);
  });

  // ---------------- Audit Trail & Snapshots ----------------
  app.get("/api/audit", async () => {
    const chain = verifyAudit(B().audit);
    return { entries: [...B().audit].reverse(), chain: { ...chain, total: B().audit.length }, snapshots: [...B().snapshots].reverse() };
  });
  app.post("/api/snapshots", async (req) => {
    const { label } = z.object({ label: z.string().trim().max(120).default("") }).parse(req.body ?? {});
    const b = B();
    const content = JSON.stringify({ wallets: b.wallets, transactions: b.transactions, contacts: b.contacts, accounts: b.accounts, prices: b.prices, extBalances: b.extBalances, settings: b.settings });
    const snap = { id: newId(), at: new Date().toISOString(), label: label || "Snapshot", hash: sha256(content), counts: counts(b) };
    b.snapshots.push(snap);
    store.audit("snapshot", "books", `Took snapshot "${snap.label}" (${snap.hash.slice(0, 12)}…)`);
    return done(snap);
  });

  // ---------------- Database ----------------
  app.get("/api/database", async () => {
    const b = B();
    const tables = (Object.keys(counts(b)) as (keyof ReturnType<typeof counts>)[]).map((t) => ({
      table: t, records: counts(b)[t], bytes: Buffer.byteLength(JSON.stringify((b as unknown as Record<string, unknown>)[t] ?? [])),
    }));
    const file = store.file;
    return {
      engine: file ? "JSON file on this computer" : "Memory only (nothing is saved)",
      file: file ?? null,
      fileBytes: file && existsSync(file) ? statSync(file).size : null,
      autoSave: !!file,
      totalRecords: tables.reduce((n, t) => n + t.records, 0),
      tables,
      saves: store.saves,
      lastSave: store.lastSave,
      canUndoRestore: !!(file ? existsSync(`${file}.before-restore`) : store.undo),
      log: [...b.dbLog].reverse().slice(0, 100),
    };
  });
  app.get("/api/backup", async (_req, reply) => {
    store.log("backup", "Downloaded a JSON backup");
    store.save();
    const name = `crypto-ledger-backup-${new Date().toISOString().slice(0, 10)}.json`;
    return reply.type("application/json").header("content-disposition", `attachment; filename="${name}"`).send(JSON.stringify(B(), null, 2));
  });
  app.post("/api/restore", { bodyLimit: 100 * 1024 * 1024 }, async (req) => {
    let next: Books;
    try {
      next = checkBooks(req.body);
    } catch (e) {
      throw new HttpError(400, `Nothing was restored. ${(e as Error).message}`);
    }
    store.undo = structuredClone(B());
    store.keepCopy("before-restore");
    const audit = B().audit;
    store.books = next;
    // The audit trail keeps the restore itself, after the restored file's own entries.
    if (!next.audit.length) next.audit = audit;
    store.audit("restore", "books", `Restored a backup: ${next.transactions.length} transactions, ${next.wallets.length} wallets`);
    store.log("restore", `Restored a backup (${next.transactions.length} transactions)`);
    return done({ restored: counts(next) });
  });
  app.post("/api/restore/undo", async () => {
    let prev: Books | undefined = store.undo ?? undefined;
    if (store.file && existsSync(`${store.file}.before-restore`)) prev = checkBooks(JSON.parse(readFileSync(`${store.file}.before-restore`, "utf8")));
    if (!prev) throw new HttpError(409, "There is no restore to undo");
    store.books = prev;
    store.undo = null;
    store.audit("restore", "books", "Undid the last restore");
    store.log("undo restore", "Put back the books from before the last restore");
    // Rename (not delete) the copy so the same restore can't be undone twice.
    store.renameCopy("before-restore", "before-restore-undone");
    return done({ restored: counts(prev) });
  });
  app.post("/api/clear", async (req) => {
    const { confirm } = z.object({ confirm: z.string() }).parse(req.body ?? {});
    if (confirm !== "CLEAR") throw new HttpError(400, 'Type CLEAR to confirm');
    const copy = store.keepCopy("before-clear");
    const keepAudit = B().audit;
    const keepLog = B().dbLog;
    store.books = { ...emptyBooks(), audit: keepAudit, dbLog: keepLog };
    store.audit("clear", "books", `Cleared the books${copy ? "; a copy was kept next to the data file" : ""}`);
    store.log("clear", copy ? `Cleared the books; copy kept at ${copy}` : "Cleared the books");
    return done({ cleared: true, copy });
  });
}
