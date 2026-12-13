import { parse } from "csv-parse/sync";
import { d, type Amount, type Transaction, type TxLabel } from "@cryptoledger/core";

export interface ImportIssue {
  row: number;
  message: string;
}

export interface ImportResult {
  transactions: Transaction[];
  issues: ImportIssue[];
}

/** Columns of the generic template. Matching is case- and space-insensitive. */
export const GENERIC_COLUMNS = [
  "Date",
  "Wallet",
  "Sent Amount",
  "Sent Currency",
  "Received Amount",
  "Received Currency",
  "Fee Amount",
  "Fee Currency",
  "Value",
  "Label",
  "Description",
  "TxHash",
] as const;

const LABELS = new Set<TxLabel>([
  "income",
  "staking",
  "mining",
  "airdrop",
  "interest",
  "gift_in",
  "gift_out",
  "lost",
  "cost",
  "internal_transfer",
]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/**
 * Parses the generic transaction template. `Value` is the base-currency market value of the
 * row and is optional. `Wallet` falls back to `defaultWallet`.
 */
export function parseGenericCsv(text: string, opts: { defaultWallet?: string; idPrefix?: string } = {}): ImportResult {
  const records: Record<string, string>[] = parse(text, {
    columns: (header: string[]) => header.map(norm),
    skip_empty_lines: true,
    trim: true,
    bom: true,
  });
  const transactions: Transaction[] = [];
  const issues: ImportIssue[] = [];
  const prefix = opts.idPrefix ?? "csv";

  records.forEach((r, i) => {
    const row = i + 2; // header is row 1
    const get = (col: string) => r[norm(col)]?.trim() || undefined;
    try {
      const dateRaw = get("Date");
      if (!dateRaw) throw new Error("Date is required");
      const timestamp = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(dateRaw) || dateRaw.length <= 10 ? dateRaw : `${dateRaw}Z`);
      if (Number.isNaN(timestamp.getTime())) throw new Error(`Invalid date "${dateRaw}"`);

      const leg = (amountCol: string, currencyCol: string): Amount | undefined => {
        const a = get(amountCol);
        const c = get(currencyCol);
        if (!a && !c) return undefined;
        if (!a || !c) throw new Error(`${amountCol} and ${currencyCol} must both be set`);
        const amount = d(a.replace(/,/g, ""));
        if (amount.isNeg()) throw new Error(`${amountCol} must be positive`);
        return amount.isZero() ? undefined : { asset: c.toUpperCase(), amount };
      };

      const wallet = get("Wallet") ?? opts.defaultWallet;
      if (!wallet) throw new Error("Wallet is required (column or default)");
      const labelRaw = get("Label")?.toLowerCase().replace(/[\s-]/g, "_");
      if (labelRaw && !LABELS.has(labelRaw as TxLabel)) throw new Error(`Unknown label "${labelRaw}"`);
      const value = get("Value");

      const tx: Transaction = {
        id: `${prefix}-${row}`,
        timestamp,
        wallet,
        sent: leg("Sent Amount", "Sent Currency"),
        received: leg("Received Amount", "Received Currency"),
        fee: leg("Fee Amount", "Fee Currency"),
        value: value ? d(value.replace(/,/g, "")) : undefined,
        label: labelRaw as TxLabel | undefined,
        description: get("Description"),
        txHash: get("TxHash"),
      };
      if (!tx.sent && !tx.received && !tx.fee) throw new Error("Row has no sent, received or fee amount");
      transactions.push(tx);
    } catch (e) {
      issues.push({ row, message: (e as Error).message });
    }
  });
  return { transactions, issues };
}

/** Any CSV as records keyed by lower-case header names (spaces and punctuation removed). */
export function parseCsvRecords(text: string): Record<string, string>[] {
  return parse(text, { columns: (header: string[]) => header.map(norm), skip_empty_lines: true, trim: true, bom: true });
}
