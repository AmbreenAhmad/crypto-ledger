import { Decimal } from "decimal.js";

// High precision, banker-safe rounding. Never use JS floats for money or quantities.
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };
export type DecimalInput = Decimal | string | number;

export const ZERO = new Decimal(0);
export const d = (v: DecimalInput): Decimal => new Decimal(v);

export function sum(values: Iterable<Decimal>): Decimal {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}
