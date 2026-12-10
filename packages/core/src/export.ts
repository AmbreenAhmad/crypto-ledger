import type { Decimal } from "./decimal.js";
import type { Disposal, JournalEntry } from "./types.js";
import type { Holding, RollforwardRow, TrialBalanceRow } from "./reports.js";

const esc = (v: unknown): string => {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (cells: unknown[]) => cells.map(esc).join(",");
const day = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: Decimal | undefined, dp: number) => (v ? v.toFixed(dp) : "");

export function toCsv(header: string[], rows: unknown[][]): string {
  return [row(header), ...rows.map(row)].join("\n") + "\n";
}

/** Journal lines in a generic GL import layout (works with QuickBooks/Xero journal imports after column mapping). */
export function journalCsv(journal: JournalEntry[], dp = 2): string {
  const rows: unknown[][] = [];
  for (const e of journal)
    for (const l of e.lines)
      rows.push([
        day(e.date),
        e.id,
        e.kind,
        l.account,
        l.debit.isZero() ? "" : l.debit.toFixed(dp),
        l.credit.isZero() ? "" : l.credit.toFixed(dp),
        l.asset ?? "",
        l.quantity?.toString() ?? "",
        l.memo ?? e.description,
      ]);
  return toCsv(["Date", "Entry", "Kind", "Account", "Debit", "Credit", "Asset", "Quantity", "Memo"], rows);
}

/** Disposal detail in a Form 8949-style layout. */
export function disposalsCsv(disposals: Disposal[], dp = 2): string {
  return toCsv(
    ["Description", "Date acquired", "Date sold", "Proceeds", "Cost basis", "Gain or loss", "Term", "Wallet", "Tx", "Missing basis"],
    disposals.map((x) => [
      `${x.amount.toString()} ${x.asset}`,
      day(x.acquiredAt),
      day(x.disposedAt),
      x.proceeds.toFixed(dp),
      x.costBasis.toFixed(dp),
      x.gain.toFixed(dp),
      x.term,
      x.wallet,
      x.txId,
      x.missingBasis ? "yes" : "",
    ]),
  );
}

export function holdingsCsv(holdings: Holding[], dp = 2): string {
  return toCsv(
    ["Asset", "Quantity", "Cost basis", "Market value", "Unrealized gain"],
    holdings.map((h) => [h.asset, h.amount.toString(), money(h.costBasis, dp), money(h.marketValue, dp), money(h.unrealizedGain, dp)]),
  );
}

export function trialBalanceCsv(rows: TrialBalanceRow[], dp = 2): string {
  return toCsv(
    ["Account", "Debit", "Credit", "Balance"],
    rows.map((r) => [r.account, r.debit.toFixed(dp), r.credit.toFixed(dp), r.balance.toFixed(dp)]),
  );
}

export function rollforwardCsv(rows: RollforwardRow[], dp = 2): string {
  return toCsv(
    ["Account", "Asset", "Opening qty", "Opening cost", "In qty", "In cost", "Out qty", "Out cost", "Closing qty", "Closing cost"],
    rows.map((r) => [
      r.account,
      r.asset ?? "",
      r.openingQty.toString(),
      r.openingCost.toFixed(dp),
      r.inQty.toString(),
      r.inCost.toFixed(dp),
      r.outQty.toString(),
      r.outCost.toFixed(dp),
      r.closingQty.toString(),
      r.closingCost.toFixed(dp),
    ]),
  );
}
