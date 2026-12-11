import { ACCOUNTS, parentAccount } from "./accounts.js";
import { Decimal, ZERO, sum } from "./decimal.js";
import type { LedgerResult } from "./ledger.js";
import type { Asset, Disposal, IncomeEvent, JournalEntry, PriceLookup, Transaction } from "./types.js";

export interface Period {
  from?: Date;
  to?: Date;
}

const inPeriod = (date: Date, p: Period) =>
  (!p.from || date.getTime() >= p.from.getTime()) && (!p.to || date.getTime() <= p.to.getTime());

export interface GainsSummary {
  shortTerm: { proceeds: Decimal; costBasis: Decimal; gain: Decimal };
  longTerm: { proceeds: Decimal; costBasis: Decimal; gain: Decimal };
  total: Decimal;
  disposals: Disposal[];
}

export function realizedGains(result: LedgerResult, period: Period = {}): GainsSummary {
  const disposals = result.disposals.filter((x) => inPeriod(x.disposedAt, period));
  const agg = (term: "short" | "long") => {
    const ds = disposals.filter((x) => x.term === term);
    return {
      proceeds: sum(ds.map((x) => x.proceeds)),
      costBasis: sum(ds.map((x) => x.costBasis)),
      gain: sum(ds.map((x) => x.gain)),
    };
  };
  const shortTerm = agg("short");
  const longTerm = agg("long");
  return { shortTerm, longTerm, total: shortTerm.gain.plus(longTerm.gain), disposals };
}

export function incomeReport(result: LedgerResult, period: Period = {}) {
  const events: IncomeEvent[] = result.income.filter((x) => inPeriod(x.timestamp, period));
  const byLabel = new Map<string, Decimal>();
  for (const e of events) byLabel.set(e.label, (byLabel.get(e.label) ?? ZERO).plus(e.value));
  return { total: sum(events.map((e) => e.value)), byLabel: Object.fromEntries(byLabel), events };
}

export interface Holding {
  asset: Asset;
  amount: Decimal;
  costBasis: Decimal;
  marketValue?: Decimal;
  unrealizedGain?: Decimal;
}

/** Open positions per asset from remaining lots, with unrealized gain when a price is available. */
export function holdings(result: LedgerResult, price?: PriceLookup, at: Date = new Date()): Holding[] {
  const map = new Map<Asset, Holding>();
  for (const lot of result.openLots) {
    const h = map.get(lot.asset) ?? { asset: lot.asset, amount: ZERO, costBasis: ZERO };
    h.amount = h.amount.plus(lot.amount);
    h.costBasis = h.costBasis.plus(lot.costBasis);
    map.set(lot.asset, h);
  }
  const out = [...map.values()].sort((a, b) => a.asset.localeCompare(b.asset));
  for (const h of out) {
    const p = price?.(h.asset, at);
    if (p) {
      h.marketValue = p.mul(h.amount);
      h.unrealizedGain = h.marketValue.minus(h.costBasis);
    }
  }
  return out;
}

export interface TrialBalanceRow {
  account: string;
  debit: Decimal;
  credit: Decimal;
  balance: Decimal; // debit - credit
}

export function trialBalance(journal: JournalEntry[], period: Period = {}, rollUp = false): TrialBalanceRow[] {
  const map = new Map<string, TrialBalanceRow>();
  for (const e of journal) {
    if (!inPeriod(e.date, period)) continue;
    for (const l of e.lines) {
      const account = rollUp ? parentAccount(l.account) : l.account;
      const row = map.get(account) ?? { account, debit: ZERO, credit: ZERO, balance: ZERO };
      row.debit = row.debit.plus(l.debit);
      row.credit = row.credit.plus(l.credit);
      row.balance = row.debit.minus(row.credit);
      map.set(account, row);
    }
  }
  return [...map.values()].sort((a, b) => a.account.localeCompare(b.account));
}

export interface RollforwardRow {
  account: string;
  asset?: Asset;
  openingQty: Decimal;
  openingCost: Decimal;
  inQty: Decimal;
  inCost: Decimal;
  outQty: Decimal;
  outCost: Decimal;
  closingQty: Decimal;
  closingCost: Decimal;
}

/** Quantity and cost rollforward of every digital-asset sub-account for a period. */
export function rollforward(journal: JournalEntry[], period: Required<Period>): RollforwardRow[] {
  const rows = new Map<string, RollforwardRow>();
  for (const e of journal) {
    if (e.date.getTime() > period.to.getTime()) continue;
    const opening = e.date.getTime() < period.from.getTime();
    for (const l of e.lines) {
      if (!l.account.startsWith(ACCOUNTS.digitalAssets)) continue;
      const r =
        rows.get(l.account) ??
        ({
          account: l.account,
          asset: l.asset,
          openingQty: ZERO,
          openingCost: ZERO,
          inQty: ZERO,
          inCost: ZERO,
          outQty: ZERO,
          outCost: ZERO,
          closingQty: ZERO,
          closingCost: ZERO,
        } as RollforwardRow);
      const qty = l.quantity ?? ZERO;
      if (opening) {
        r.openingQty = r.openingQty.plus(qty);
        r.openingCost = r.openingCost.plus(l.debit).minus(l.credit);
      } else {
        if (qty.gte(0)) r.inQty = r.inQty.plus(qty);
        else r.outQty = r.outQty.plus(qty.neg());
        r.inCost = r.inCost.plus(l.debit);
        r.outCost = r.outCost.plus(l.credit);
      }
      r.closingQty = r.openingQty.plus(r.inQty).minus(r.outQty);
      r.closingCost = r.openingCost.plus(r.inCost).minus(r.outCost);
      rows.set(l.account, r);
    }
  }
  return [...rows.values()].sort((a, b) => a.account.localeCompare(b.account));
}

export interface WalletSummary {
  wallet: string;
  transactions: number;
  realizedGain: Decimal;
  income: Decimal;
  costBasis: Decimal;
  marketValue?: Decimal;
  unrealizedGain?: Decimal;
  holdings: Holding[];
}

/**
 * Per-wallet view: open positions from remaining lots (by the wallet that holds them now),
 * realized gains and income booked in the wallet, and how many transactions touched it.
 */
export function walletSummary(
  result: LedgerResult,
  transactions: Transaction[],
  price?: PriceLookup,
  at: Date = new Date(),
  period: Period = {},
): WalletSummary[] {
  const wallets = new Map<string, WalletSummary>();
  const get = (w: string) => {
    let s = wallets.get(w);
    if (!s) {
      s = { wallet: w, transactions: 0, realizedGain: ZERO, income: ZERO, costBasis: ZERO, holdings: [] };
      wallets.set(w, s);
    }
    return s;
  };
  for (const t of transactions) {
    if (!inPeriod(t.timestamp, period)) continue;
    get(t.wallet).transactions++;
    if (t.toWallet && t.toWallet !== t.wallet) get(t.toWallet).transactions++;
  }
  for (const x of result.disposals)
    if (inPeriod(x.disposedAt, period)) get(x.wallet).realizedGain = get(x.wallet).realizedGain.plus(x.gain);
  for (const x of result.income)
    if (inPeriod(x.timestamp, period)) get(x.wallet).income = get(x.wallet).income.plus(x.value);

  const byWallet = new Map<string, LedgerResult["openLots"]>();
  for (const lot of result.openLots) {
    const list = byWallet.get(lot.wallet) ?? [];
    list.push(lot);
    byWallet.set(lot.wallet, list);
  }
  for (const [wallet, lots] of byWallet) {
    const s = get(wallet);
    s.holdings = holdings({ ...result, openLots: lots }, price, at);
    s.costBasis = sum(s.holdings.map((h) => h.costBasis));
    if (s.holdings.length && s.holdings.every((h) => h.marketValue)) {
      s.marketValue = sum(s.holdings.map((h) => h.marketValue!));
      s.unrealizedGain = s.marketValue.minus(s.costBasis);
    }
  }
  return [...wallets.values()].sort((a, b) => a.wallet.localeCompare(b.wallet));
}
