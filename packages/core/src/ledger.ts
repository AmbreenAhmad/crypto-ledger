import { ACCOUNTS, assetAccount } from "./accounts.js";
import { classify } from "./classify.js";
import { Decimal, ZERO, sum } from "./decimal.js";
import { LotBook } from "./lots.js";
import type {
  Amount,
  Asset,
  Disposal,
  IncomeEvent,
  JournalEntry,
  JournalLine,
  LedgerConfig,
  Lot,
  PriceLookup,
  Transaction,
  TxKind,
  Warning,
} from "./types.js";

export interface LedgerResult {
  config: Required<LedgerConfig>;
  disposals: Disposal[];
  income: IncomeEvent[];
  journal: JournalEntry[];
  warnings: Warning[];
  openLots: Lot[];
}

const DAY_MS = 86_400_000;
const noPrices: PriceLookup = () => undefined;

export function withDefaults(cfg: LedgerConfig): Required<LedgerConfig> {
  return { longTermDays: 365, fiatDecimals: 2, ...cfg };
}

/**
 * Runs every transaction through the lot book in time order and produces disposals (realized
 * gains), income events, balanced double-entry journal entries and the remaining open lots.
 * Pure: no I/O. Prices come from `price` unless a transaction carries its own `value`.
 */
export function runLedger(
  transactions: Transaction[],
  config: LedgerConfig,
  price: PriceLookup = noPrices,
): LedgerResult {
  const cfg = withDefaults(config);
  const base = cfg.baseCurrency;
  const book = new LotBook(cfg.method, cfg.pooling);
  const disposals: Disposal[] = [];
  const income: IncomeEvent[] = [];
  const journal: JournalEntry[] = [];
  const warnings: Warning[] = [];

  const ordered = transactions
    .map((tx, i) => ({ tx, i }))
    .sort((a, b) => a.tx.timestamp.getTime() - b.tx.timestamp.getTime() || a.i - b.i)
    .map((x) => x.tx);

  const daAccount = (asset: Asset, wallet: string) =>
    asset === base
      ? assetAccount(ACCOUNTS.cash, asset, wallet)
      : assetAccount(ACCOUNTS.digitalAssets, asset, cfg.pooling === "wallet" ? wallet : undefined);

  for (const tx of ordered) {
    let kind: TxKind;
    try {
      kind = classify(tx, base);
    } catch (e) {
      warnings.push({ txId: tx.id, code: "UNSUPPORTED", message: (e as Error).message });
      continue;
    }
    const lines: JournalLine[] = [];
    const dr = (account: string, amount: Decimal, asset?: Asset, quantity?: Decimal, memo?: string) =>
      lines.push({ account, debit: amount, credit: ZERO, asset, quantity, memo });
    const cr = (account: string, amount: Decimal, asset?: Asset, quantity?: Decimal, memo?: string) =>
      lines.push({ account, debit: ZERO, credit: amount, asset, quantity, memo });

    const inWallet = tx.toWallet ?? tx.wallet;

    /** Base-currency value of one unit of `asset`, using the tx's own implied rate when possible. */
    const unitPrice = (asset: Asset): Decimal | undefined => {
      if (asset === base) return new Decimal(1);
      if (tx.value) {
        if (tx.received?.asset === asset && tx.received.amount.gt(0)) return tx.value.div(tx.received.amount);
        if (tx.sent?.asset === asset && tx.sent.amount.gt(0)) return tx.value.div(tx.sent.amount);
      }
      // Implied rate from the fiat leg of a buy or sell.
      if (tx.sent?.asset === base && tx.received?.asset === asset && tx.received.amount.gt(0))
        return tx.sent.amount.div(tx.received.amount);
      if (tx.received?.asset === base && tx.sent?.asset === asset && tx.sent.amount.gt(0))
        return tx.received.amount.div(tx.sent.amount);
      return price(asset, tx.timestamp);
    };

    const valueOf = (amt: Amount | undefined): Decimal => {
      if (!amt) return ZERO;
      const p = unitPrice(amt.asset);
      if (!p) {
        warnings.push({
          txId: tx.id,
          code: "MISSING_PRICE",
          message: `No ${base} price for ${amt.asset} at ${tx.timestamp.toISOString()}; valued at 0`,
        });
        return ZERO;
      }
      return p.mul(amt.amount);
    };

    /** Market value of the transaction: explicit value, else fiat leg, else received, else sent. */
    const txValue = (): Decimal => {
      if (tx.value) return tx.value;
      if (tx.received?.asset === base) return tx.received.amount;
      if (tx.sent?.asset === base) return tx.sent.amount;
      return tx.received ? valueOf(tx.received) : valueOf(tx.sent);
    };

    const acquire = (amt: Amount, wallet: string, cost: Decimal) => {
      if (amt.asset === base) {
        dr(daAccount(base, wallet), amt.amount, base, amt.amount);
        return;
      }
      book.add({
        asset: amt.asset,
        wallet,
        amount: amt.amount,
        costBasis: cost,
        acquiredAt: tx.timestamp,
        sourceTxId: tx.id,
      });
      dr(daAccount(amt.asset, wallet), cost, amt.asset, amt.amount);
    };

    /** Removes quantity at cost; returns slices without recording a taxable disposal. */
    const removeAtCost = (amt: Amount, wallet: string) => {
      const slices = book.take(amt.asset, wallet, amt.amount, tx.timestamp, tx.id);
      const cost = sum(slices.map((s) => s.costBasis));
      if (slices.some((s) => s.missingBasis))
        warnings.push({
          txId: tx.id,
          code: "MISSING_BASIS",
          message: `Not enough ${amt.asset} in ${cfg.pooling === "wallet" ? wallet : "pool"}; zero cost assumed for shortfall`,
        });
      cr(daAccount(amt.asset, wallet), cost, amt.asset, amt.amount.neg());
      return { slices, cost };
    };

    /** Taxable disposal: removes lots, allocates proceeds, posts cost and gain/loss. */
    const dispose = (amt: Amount, wallet: string, proceeds: Decimal) => {
      if (amt.asset === base) {
        cr(daAccount(base, wallet), amt.amount, base, amt.amount.neg());
        return;
      }
      const { slices, cost } = removeAtCost(amt, wallet);
      let allocated = ZERO;
      slices.forEach((s, i) => {
        const p =
          i === slices.length - 1 ? proceeds.minus(allocated) : proceeds.mul(s.amount).div(amt.amount);
        allocated = allocated.plus(p);
        const held = tx.timestamp.getTime() - s.lot.acquiredAt.getTime();
        disposals.push({
          txId: tx.id,
          asset: amt.asset,
          wallet,
          amount: s.amount,
          proceeds: p,
          costBasis: s.costBasis,
          gain: p.minus(s.costBasis),
          acquiredAt: s.lot.acquiredAt,
          disposedAt: tx.timestamp,
          term: held > cfg.longTermDays * DAY_MS ? "long" : "short",
          lotId: s.lot.id,
          missingBasis: s.missingBasis,
        });
      });
      const gain = proceeds.minus(cost);
      if (gain.gt(0)) cr(ACCOUNTS.realizedGain, gain, undefined, undefined, `${amt.asset} gain`);
      if (gain.lt(0)) dr(ACCOUNTS.realizedGain, gain.neg(), undefined, undefined, `${amt.asset} loss`);
    };

    /** Pays the fee leg (disposing crypto if needed) and returns its value; caller posts the debit. */
    const feeValueOf = (fee: Amount | undefined): Decimal =>
      !fee || fee.amount.lte(0) ? ZERO : valueOf(fee);
    const disposeFee = (fee: Amount | undefined, v: Decimal) => {
      if (fee && fee.amount.gt(0)) dispose(fee, tx.wallet, v);
    };
    const payFee = (fee: Amount | undefined): Decimal => {
      const v = feeValueOf(fee);
      disposeFee(fee, v);
      return v;
    };
    const expenseFee = (fee: Amount | undefined) => {
      const v = payFee(fee);
      if (v.gt(0)) dr(ACCOUNTS.fees, v, undefined, undefined, `fee ${fee!.amount} ${fee!.asset}`);
    };

    const { sent, received, fee } = tx;
    switch (kind) {
      case "buy": {
        // Fee is valued first but paid after acquiring, since it is often taken from the asset bought.
        const feeValue = feeValueOf(fee);
        cr(daAccount(base, tx.wallet), sent!.amount, base, sent!.amount.neg());
        acquire(received!, inWallet, sent!.amount.plus(feeValue));
        disposeFee(fee, feeValue);
        break;
      }
      case "sell": {
        const feeValue = payFee(fee);
        dispose(sent!, tx.wallet, received!.amount.minus(feeValue));
        dr(daAccount(base, inWallet), received!.amount, base, received!.amount);
        break;
      }
      case "trade": {
        const value = txValue();
        const feeValue = feeValueOf(fee);
        dispose(sent!, tx.wallet, value);
        acquire(received!, inWallet, value.plus(feeValue));
        disposeFee(fee, feeValue);
        break;
      }
      case "deposit": {
        const value = txValue();
        acquire(received!, inWallet, value);
        cr(ACCOUNTS.clearing, value, undefined, undefined, "unmatched deposit");
        expenseFee(fee);
        break;
      }
      case "withdrawal": {
        const value = txValue();
        dispose(sent!, tx.wallet, value);
        dr(ACCOUNTS.clearing, value, undefined, undefined, "unmatched withdrawal");
        expenseFee(fee);
        break;
      }
      case "fiat_deposit": {
        acquire(received!, inWallet, received!.amount);
        cr(ACCOUNTS.clearing, received!.amount, undefined, undefined, "fiat deposit");
        expenseFee(fee);
        break;
      }
      case "fiat_withdrawal": {
        dispose(sent!, tx.wallet, sent!.amount);
        dr(ACCOUNTS.clearing, sent!.amount, undefined, undefined, "fiat withdrawal");
        expenseFee(fee);
        break;
      }
      case "income": {
        const value = txValue();
        acquire(received!, inWallet, value);
        cr(ACCOUNTS.income, value, undefined, undefined, tx.label);
        income.push({
          txId: tx.id,
          asset: received!.asset,
          wallet: inWallet,
          amount: received!.amount,
          value,
          label: tx.label!,
          timestamp: tx.timestamp,
        });
        expenseFee(fee);
        break;
      }
      case "transfer": {
        const asset = sent!.asset;
        const moved = Decimal.min(sent!.amount, received!.amount);
        if (asset === base) {
          cr(daAccount(base, tx.wallet), moved, base, moved.neg());
          dr(daAccount(base, inWallet), moved, base, moved);
        } else {
          const slices = book.take(asset, tx.wallet, moved, tx.timestamp, tx.id);
          if (slices.some((s) => s.missingBasis))
            warnings.push({
              txId: tx.id,
              code: "MISSING_BASIS",
              message: `Transfer of ${asset} exceeds holdings in ${tx.wallet}; zero cost assumed for shortfall`,
            });
          for (const s of slices)
            book.add({
              asset,
              wallet: inWallet,
              amount: s.amount,
              costBasis: s.costBasis,
              acquiredAt: s.lot.acquiredAt,
              sourceTxId: s.lot.sourceTxId,
            });
          const cost = sum(slices.map((s) => s.costBasis));
          const from = daAccount(asset, tx.wallet);
          const to = daAccount(asset, inWallet);
          if (from !== to) {
            cr(from, cost, asset, moved.neg(), `to ${inWallet}`);
            dr(to, cost, asset, moved, `from ${tx.wallet}`);
          }
        }
        // Amount lost in transit is a network fee unless an explicit fee leg exists.
        const gap = sent!.amount.minus(received!.amount);
        expenseFee(fee ?? (gap.gt(0) ? { asset, amount: gap } : undefined));
        break;
      }
      case "gift_out":
      case "lost": {
        const { cost } = removeAtCost(sent!, tx.wallet);
        dr(ACCOUNTS.lostGifted, cost, undefined, undefined, kind);
        expenseFee(fee);
        break;
      }
      case "cost": {
        const value = txValue();
        dispose(sent!, tx.wallet, value);
        dr(ACCOUNTS.payments, value, undefined, undefined, tx.description);
        expenseFee(fee);
        break;
      }
      case "fee_only": {
        expenseFee(fee);
        break;
      }
    }

    const debits = sum(lines.map((l) => l.debit));
    const credits = sum(lines.map((l) => l.credit));
    if (!debits.eq(credits))
      warnings.push({
        txId: tx.id,
        code: "UNBALANCED",
        message: `Journal entry unbalanced: debits ${debits} vs credits ${credits}`,
      });
    journal.push({
      id: `je-${tx.id}`,
      txId: tx.id,
      date: tx.timestamp,
      kind,
      description: tx.description ?? kind,
      lines: lines.filter((l) => !l.debit.eq(0) || !l.credit.eq(0) || (l.quantity && !l.quantity.eq(0))),
    });
  }

  return { config: cfg, disposals, income, journal, warnings, openLots: book.openLots() };
}
