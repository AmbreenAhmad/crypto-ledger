import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  Decimal,
  disposalsCsv,
  holdings,
  holdingsCsv,
  incomeReport,
  journalCsv,
  realizedGains,
  rollforward,
  rollforwardCsv,
  trialBalance,
  trialBalanceCsv,
} from "@cryptoledger/core";
import { compute, latestPrices } from "./books.js";
import type { BookStore } from "./store.js";

const Period = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** The Home page: the previous home page's figures, from the saved books. */
export function registerHomeRoutes(app: FastifyInstance, store: BookStore) {
  const run = (query: unknown) => {
    const q = Period.parse(query);
    const c = compute(store.books);
    const from = q.from ? new Date(`${q.from}T00:00:00Z`) : new Date(0);
    const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : new Date("9999-12-31");
    const at = q.to ? to : new Date();
    // Holdings are valued at the latest recorded price on or before the date, like the Dashboard.
    const latest = latestPrices(store.books, at);
    const base = store.books.settings.baseCurrency;
    const valueAt = (asset: string) => (asset === base ? new Decimal(1) : latest.get(asset)?.price);
    return { ...c, period: { from, to }, at, valueAt };
  };

  app.get("/api/home", async (req) => {
    const c = run(req.query);
    const gains = realizedGains(c.result, c.period);
    const b = store.books;
    return {
      settings: { method: b.settings.method, pooling: b.settings.pooling, base: b.settings.baseCurrency },
      counts: { transactions: b.transactions.length, wallets: b.wallets.length, prices: b.prices.length },
      realized: { shortTerm: gains.shortTerm, longTerm: gains.longTerm, total: gains.total },
      income: incomeReport(c.result, c.period).total,
      holdings: holdings(c.result, c.valueAt, c.at),
      warnings: c.result.warnings,
    };
  });

  const csv: Record<string, (c: ReturnType<typeof run>) => string> = {
    "disposals.csv": ({ result, period }) => disposalsCsv(realizedGains(result, period).disposals),
    "journal.csv": ({ result, period }) => journalCsv(result.journal.filter((e) => e.date >= period.from && e.date <= period.to)),
    "trial-balance.csv": ({ result, period }) => trialBalanceCsv(trialBalance(result.journal, { to: period.to })),
    "rollforward.csv": ({ result, period }) => rollforwardCsv(rollforward(result.journal, period)),
    "holdings.csv": ({ result, valueAt, at }) => holdingsCsv(holdings(result, valueAt, at)),
  };
  app.get<{ Params: { name: string } }>("/api/home/:name", async (req, reply) => {
    const fn = csv[req.params.name];
    if (!fn) return reply.status(404).send({ error: `Unknown report. Try: ${Object.keys(csv).join(", ")}` });
    return reply
      .type("text/csv")
      .header("content-disposition", `attachment; filename="${req.params.name}"`)
      .send(fn(run(req.query)));
  });
}
