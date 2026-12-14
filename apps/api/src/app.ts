import { readFileSync } from "node:fs";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import {
  PriceTable,
  disposalsCsv,
  holdings,
  holdingsCsv,
  incomeReport,
  journalCsv,
  matchTransfers,
  realizedGains,
  rollforward,
  rollforwardCsv,
  runLedger,
  trialBalance,
  trialBalanceCsv,
  walletSummary,
  type Transaction,
} from "@cryptoledger/core";
import { parseGenericCsv, parsePricesCsv } from "@cryptoledger/importers";
import { registerAdminRoutes } from "./routes-admin.js";
import { Auth, registerAuth } from "./auth.js";
import { KeyStore } from "./evm-history.js";
import { looksLikeAddress } from "./live.js";
import { registerLiveRoutes } from "./routes-live.js";
import { registerBookRoutes } from "./routes.js";
import type { Fetch } from "./live.js";
import { BookStore } from "./store.js";

export interface AppOptions {
  /** JSON file the app's books are saved to. Without it the books live in memory only (tests). */
  dataFile?: string;
  /** Used for live prices and on-chain balances. Tests pass a fake one. */
  fetch?: Fetch;
  /** File holding the sign-in (a salted hash, never the password). Without it, no sign-in is asked for (tests). */
  usersFile?: string;
  /** File holding API keys (kept out of the books, so backups never carry them). */
  keysFile?: string;
  /** Pause between paged history requests (tests use 0). */
  pause?: number;
}

/**
 * HTTP API over the accounting core, plus the app pages.
 * - /api/*: the books (wallets, transactions, contacts, categories, prices), saved to `dataFile`.
 * - /transactions, /prices, /reports: the classic CSV-in, reports-out routes, kept in memory.
 */
export function buildApp(opts: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const store = new BookStore(opts.dataFile);
  // Wallets saved with the address typed into the Name box get it as their address.
  const fixed = store.books.wallets.filter((w) => !w.address && looksLikeAddress(w.network, w.name));
  for (const w of fixed) {
    w.address = w.name.trim();
    store.audit("update", "wallet", `Used the name of "${w.name}" as its address (it was a ${w.network} address)`);
  }
  if (fixed.length) store.save();
  let transactions: Transaction[] = [];
  let prices = new PriceTable();
  let importSeq = 0;

  app.addContentTypeParser("text/csv", { parseAs: "string" }, (_req, body, done) => done(null, body));

  const ReportQuery = z.object({
    method: z.enum(["FIFO", "LIFO", "HIFO"]).default("FIFO"),
    pooling: z.enum(["wallet", "universal"]).default("wallet"),
    base: z.string().default("USD"),
    from: z.string().optional(),
    to: z.string().optional(),
    matchTransfers: z.enum(["true", "false"]).default("true"),
  });

  const compute = (query: unknown) => {
    const q = ReportQuery.parse(query);
    const txs = q.matchTransfers === "true" ? matchTransfers(transactions).transactions : transactions;
    const result = runLedger(txs, { baseCurrency: q.base.toUpperCase(), method: q.method, pooling: q.pooling }, prices.lookup);
    const from = q.from ? new Date(q.from) : new Date(0);
    const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : new Date("9999-12-31");
    return { result, txs, period: { from, to }, at: q.to ? to : new Date() };
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      const first = err.issues[0];
      const where = first?.path.length ? `${first.path.join(".")}: ` : "";
      return reply.status(400).send({ error: first ? `${where}${first.message}` : "Invalid request", issues: err.issues });
    }
    const e = err as { statusCode?: number; message?: string };
    return reply.status(e.statusCode ?? 500).send({ error: e.message ?? "Internal error" });
  });

  // Home page and sample data for the browser UI.
  const asset = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const pages: Record<string, string> = {
    "/": asset("../public/home.html"),
    "/app": asset("../public/app.html"),
    "/classic": asset("../public/index.html"),
    "/wallets": asset("../public/wallets.html"),
  };
  if (opts.usersFile) registerAuth(app, new Auth(opts.usersFile), store, asset("../public/signin.html"), asset("../public/signin.js"));
  for (const [path, html] of Object.entries(pages))
    app.get(path, async (_req, reply) => reply.type("text/html; charset=utf-8").send(html));
  const files: Record<string, [string, string]> = {
    "/theme.css": ["../public/theme.css", "text/css"],
    "/app.css": ["../public/app.css", "text/css"],
    "/app.js": ["../public/app.js", "text/javascript"],
  };
  for (const [path, [rel, type]] of Object.entries(files)) {
    const body = asset(rel);
    app.get(path, async (_req, reply) => reply.type(`${type}; charset=utf-8`).send(body));
  }
  const samples: Record<string, string> = {
    "transactions.csv": "../../../examples/transactions.csv",
    "prices.csv": "../../../examples/prices.csv",
  };
  app.get<{ Params: { name: string } }>("/examples/:name", async (req, reply) => {
    const rel = samples[req.params.name];
    if (!rel) return reply.status(404).send({ error: "Unknown sample" });
    return reply.type("text/csv").send(asset(rel));
  });

  app.get("/health", async () => ({ ok: true }));

  registerBookRoutes(app, store, {
    tx: asset(samples["transactions.csv"]!),
    prices: asset(samples["prices.csv"]!),
  });
  registerAdminRoutes(app, store);
  registerLiveRoutes(app, store, opts.fetch ?? fetch, new KeyStore(opts.keysFile), { pause: opts.pause });

  app.post("/transactions/import", async (req, reply) => {
    const { wallet } = z.object({ wallet: z.string().optional() }).parse(req.query);
    if (typeof req.body !== "string") return reply.status(415).send({ error: "Send the CSV as text/csv" });
    const r = parseGenericCsv(req.body, { defaultWallet: wallet, idPrefix: `imp${++importSeq}` });
    transactions.push(...r.transactions);
    return { imported: r.transactions.length, issues: r.issues };
  });

  app.get("/transactions", async () => ({ transactions }));
  app.delete("/transactions", async () => {
    transactions = [];
    prices = new PriceTable();
    return { cleared: true };
  });

  app.post("/prices/import", async (req, reply) => {
    if (typeof req.body !== "string") return reply.status(415).send({ error: "Send the CSV as text/csv" });
    parsePricesCsv(req.body, prices);
    return { ok: true };
  });

  app.get("/reports/summary", async (req) => {
    const { result, period, at } = compute(req.query);
    const gains = realizedGains(result, period);
    return {
      config: result.config,
      realized: { shortTerm: gains.shortTerm, longTerm: gains.longTerm, total: gains.total },
      income: incomeReport(result, period).total,
      holdings: holdings(result, prices.lookup, at),
      warnings: result.warnings,
    };
  });

  app.get("/reports/wallets", async (req) => {
    const { result, txs, period, at } = compute(req.query);
    return { wallets: walletSummary(result, txs, prices.lookup, at, period) };
  });

  const csvReports: Record<string, (c: ReturnType<typeof compute>) => string> = {
    "disposals.csv": ({ result, period }) => disposalsCsv(realizedGains(result, period).disposals),
    "journal.csv": ({ result, period }) =>
      journalCsv(result.journal.filter((e) => e.date >= period.from && e.date <= period.to)),
    "trial-balance.csv": ({ result, period }) => trialBalanceCsv(trialBalance(result.journal, { to: period.to })),
    "rollforward.csv": ({ result, period }) => rollforwardCsv(rollforward(result.journal, period)),
    "holdings.csv": ({ result, at }) => holdingsCsv(holdings(result, prices.lookup, at)),
  };
  app.get<{ Params: { name: string } }>("/reports/:name", async (req, reply) => {
    const fn = csvReports[req.params.name];
    if (!fn) return reply.status(404).send({ error: `Unknown report. Try: ${Object.keys(csvReports).join(", ")}` });
    return reply.type("text/csv").send(fn(compute(req.query)));
  });

  return app;
}
