#!/usr/bin/env -S npx tsx
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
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
  type CostBasisMethod,
  type Transaction,
} from "@cryptoledger/core";
import { parseGenericCsv, parsePricesCsv } from "@cryptoledger/importers";

const HELP = `cryptoledger report --tx <file.csv> [--tx <file2.csv>] [options]

Options:
  --tx <file>          Transactions in the generic CSV template (repeatable)
  --prices <file>      Price history CSV (Asset,Date,Price)
  --method <m>         FIFO | LIFO | HIFO           (default FIFO)
  --pooling <p>        wallet | universal           (default wallet)
  --base <ccy>         Base currency                (default USD)
  --from <date>        Period start, e.g. 2024-01-01
  --to <date>          Period end,   e.g. 2024-12-31
  --no-match           Do not auto-match transfers between own wallets
  --out <dir>          Write CSV reports to this folder (default ./out)
`;

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tx: { type: "string", multiple: true },
      prices: { type: "string" },
      method: { type: "string", default: "FIFO" },
      pooling: { type: "string", default: "wallet" },
      base: { type: "string", default: "USD" },
      from: { type: "string" },
      to: { type: "string" },
      "no-match": { type: "boolean", default: false },
      out: { type: "string", default: "out" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals[0] !== "report" || !values.tx?.length) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }
  const method = values.method!.toUpperCase() as CostBasisMethod;
  if (!["FIFO", "LIFO", "HIFO"].includes(method)) throw new Error(`Unknown method ${values.method}`);
  const pooling = values.pooling as "wallet" | "universal";

  let txs: Transaction[] = [];
  values.tx.forEach((file, i) => {
    const r = parseGenericCsv(readFileSync(file, "utf8"), { idPrefix: `f${i + 1}` });
    for (const issue of r.issues) console.warn(`! ${file} row ${issue.row}: ${issue.message}`);
    txs.push(...r.transactions);
  });
  if (!values["no-match"]) {
    const m = matchTransfers(txs);
    txs = m.transactions;
    if (m.matches.length) console.log(`Matched ${m.matches.length} transfer(s) between own wallets`);
  }
  const prices = values.prices ? parsePricesCsv(readFileSync(values.prices, "utf8")) : undefined;
  const result = runLedger(txs, { baseCurrency: values.base!.toUpperCase(), method, pooling }, prices?.lookup);

  const from = values.from ? new Date(values.from) : new Date(0);
  const to = values.to ? new Date(`${values.to}T23:59:59.999Z`) : new Date("9999-12-31");
  const period = { from, to };
  const gains = realizedGains(result, period);
  const inc = incomeReport(result, period);
  const hold = holdings(result, prices?.lookup, values.to ? to : new Date());
  const journal = result.journal.filter((e) => e.date >= from && e.date <= to);

  mkdirSync(values.out!, { recursive: true });
  const write = (name: string, body: string) => writeFileSync(join(values.out!, name), body);
  write("disposals.csv", disposalsCsv(gains.disposals));
  write("journal.csv", journalCsv(journal));
  write("trial-balance.csv", trialBalanceCsv(trialBalance(result.journal, { to })));
  write("rollforward.csv", rollforwardCsv(rollforward(result.journal, period)));
  write("holdings.csv", holdingsCsv(hold));
  write("warnings.csv", ["TxId,Code,Message", ...result.warnings.map((w) => `${w.txId},${w.code},"${w.message.replace(/"/g, '""')}"`)].join("\n") + "\n");

  const f = (v: { toFixed(n: number): string }) => v.toFixed(2);
  console.log(`\n${method} / ${pooling} pooling / ${result.config.baseCurrency}`);
  console.log(`Transactions:        ${txs.length}`);
  console.log(`Short-term gain:     ${f(gains.shortTerm.gain)}`);
  console.log(`Long-term gain:      ${f(gains.longTerm.gain)}`);
  console.log(`Total realized gain: ${f(gains.total)}`);
  console.log(`Income:              ${f(inc.total)}`);
  for (const h of hold)
    console.log(`  ${h.asset.padEnd(6)} ${h.amount.toString().padStart(14)}  cost ${f(h.costBasis)}${h.unrealizedGain ? `  unrealized ${f(h.unrealizedGain)}` : ""}`);
  if (result.warnings.length) console.log(`Warnings:            ${result.warnings.length} (see warnings.csv)`);
  console.log(`Reports written to ${values.out}/`);
}

try {
  main();
} catch (e) {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
}
