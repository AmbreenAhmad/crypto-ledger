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

/**
 * HTTP API over the accounting core. State is in memory for now; the Postgres store
 * (packages/db) replaces it in a later step behind the same routes.
 */
export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false });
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
    if (err instanceof z.ZodError) return reply.status(400).send({ error: "Invalid query", issues: err.issues });
    const e = err as { statusCode?: number; message?: string };
    return reply.status(e.statusCode ?? 500).send({ error: e.message ?? "Internal error" });
  });

  // Home page and sample data for the browser UI.
  const asset = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const pages: Record<string, string> = {
    "/": asset("../public/index.html"),
    "/wallets": asset("../public/wallets.html"),
  };
  for (const [path, html] of Object.entries(pages))
    app.get(path, async (_req, reply) => reply.type("text/html; charset=utf-8").send(html));
  const theme = asset("../public/theme.css");
  app.get("/theme.css", async (_req, reply) => reply.type("text/css; charset=utf-8").send(theme));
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
