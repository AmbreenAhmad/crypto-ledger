import { parse } from "csv-parse/sync";
import { PriceTable } from "@cryptoledger/core";

/** Loads a price history CSV with columns Asset, Date, Price (base currency per unit). */
export function parsePricesCsv(text: string, table = new PriceTable()): PriceTable {
  const rows: Record<string, string>[] = parse(text, {
    columns: (h: string[]) => h.map((x) => x.toLowerCase().trim()),
    skip_empty_lines: true,
    trim: true,
    bom: true,
  });
  for (const r of rows) {
    if (!r.asset || !r.date || !r.price) continue;
    table.set(r.asset.toUpperCase(), new Date(r.date), r.price);
  }
  return table;
}

export interface PriceRowInput {
  asset: string;
  date: string;
  price: string;
}

/**
 * Reads the same Asset, Date, Price file as rows to keep, checking every row. Returns the
 * problems with their row numbers instead of skipping bad rows.
 */
export function parsePriceRows(text: string): { rows: PriceRowInput[]; issues: { row: number; message: string }[] } {
  const records: Record<string, string>[] = parse(text, {
    columns: (h: string[]) => h.map((x) => x.toLowerCase().trim()),
    skip_empty_lines: true,
    trim: true,
    bom: true,
  });
  const rows: PriceRowInput[] = [];
  const issues: { row: number; message: string }[] = [];
  records.forEach((r, i) => {
    const row = i + 2;
    const asset = (r.asset ?? "").toUpperCase();
    const date = r.date ?? "";
    const price = (r.price ?? "").replace(/,/g, "");
    if (!asset) issues.push({ row, message: "Asset is required" });
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()))
      issues.push({ row, message: `Date must be YYYY-MM-DD, got "${date}"` });
    else if (!/^\d+(\.\d+)?$/.test(price)) issues.push({ row, message: `Price must be a positive number, got "${r.price ?? ""}"` });
    else rows.push({ asset, date, price });
  });
  return { rows, issues };
}
