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
