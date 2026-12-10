import { d, sum, type Transaction, type LedgerResult } from "../src/index.js";

let n = 0;
export const tx = (date: string, t: Partial<Omit<Transaction, "timestamp">> & { wallet?: string }): Transaction => ({
  id: t.id ?? `t${++n}`,
  timestamp: new Date(date),
  wallet: t.wallet ?? "Exchange",
  ...t,
});
export const amt = (amount: string | number, asset: string) => ({ asset, amount: d(amount) });

export function expectBalanced(result: LedgerResult) {
  for (const e of result.journal) {
    const dr = sum(e.lines.map((l) => l.debit));
    const cr = sum(e.lines.map((l) => l.credit));
    if (!dr.eq(cr)) throw new Error(`Entry ${e.id} unbalanced: ${dr} != ${cr}`);
  }
  if (result.warnings.some((w) => w.code === "UNBALANCED")) throw new Error("UNBALANCED warning present");
}
