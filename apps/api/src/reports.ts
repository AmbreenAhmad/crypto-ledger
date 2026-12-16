import {
  ACCOUNTS,
  Decimal,
  ZERO,
  parentAccount,
  sum,
  toCsv,
  type CostBasisMethod,
  type JournalEntry,
  type Transaction,
} from "@cryptoledger/core";
import { compute, latestPrices, transactionRows, type Computed } from "./books.js";
import type { Books } from "./store.js";

/**
 * The Reports, Tax Engine and Journal Entries pages. Every figure comes from the engine's
 * journal, disposals and lots; nothing here invents a number. Values are decimal strings.
 */

const s = (v?: Decimal | null) => (v === undefined || v === null ? null : v.toString());
const DAY = 86_400_000;

export interface Range {
  from: Date;
  to: Date;
}
export type Scope = { kind: "all" } | { kind: "wallet"; wallet: string } | { kind: "asset"; asset: string };

export function parseScope(raw?: string): Scope {
  if (raw?.startsWith("wallet:")) return { kind: "wallet", wallet: raw.slice(7) };
  if (raw?.startsWith("asset:")) return { kind: "asset", asset: raw.slice(6).toUpperCase() };
  return { kind: "all" };
}
const scopeName = (sc: Scope) => (sc.kind === "all" ? "Full Portfolio" : sc.kind === "wallet" ? sc.wallet : `${sc.asset} only`);

/** Default period: the first transaction's day up to today. */
export function parseRange(books: Books, from?: string, to?: string): Range {
  const first = books.transactions.reduce<string | undefined>((m, t) => (!m || t.date < m ? t.date : m), undefined);
  const f = from ? new Date(`${from}T00:00:00Z`) : new Date(`${(first ?? new Date().toISOString()).slice(0, 10)}T00:00:00Z`);
  const t = to ? new Date(`${to}T23:59:59.999Z`) : new Date(`${new Date().toISOString().slice(0, 10)}T23:59:59.999Z`);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw Object.assign(new Error("Dates must be YYYY-MM-DD"), { statusCode: 400 });
  if (f > t) throw Object.assign(new Error("From must be on or before To"), { statusCode: 400 });
  return { from: f, to: t };
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);

function txById(c: Computed) {
  return new Map<string, Transaction>(c.transactions.map((t) => [t.id, t]));
}
/** Journal entries that belong to the scope. */
function scopedJournal(c: Computed, sc: Scope): JournalEntry[] {
  if (sc.kind === "all") return c.result.journal;
  const txs = txById(c);
  if (sc.kind === "wallet")
    return c.result.journal.filter((e) => {
      const t = txs.get(e.txId);
      return t && (t.wallet === sc.wallet || t.toWallet === sc.wallet);
    });
  return c.result.journal.filter((e) => e.lines.some((l) => l.asset === sc.asset));
}
const inRange = (d: Date, r: Range) => d >= r.from && d <= r.to;

// ---------------------------------------------------------------- Balance Report
export function balanceReport(books: Books, sc: Scope, r: Range) {
  const c = compute(books);
  const rows = transactionRows(books, c);
  type Agg = { opening: Decimal; inflows: Decimal; outflows: Decimal; tin: Decimal; tout: Decimal; fees: Decimal };
  const by = new Map<string, Agg>();
  const get = (a: string) => {
    let x = by.get(a);
    if (!x) by.set(a, (x = { opening: ZERO, inflows: ZERO, outflows: ZERO, tin: ZERO, tout: ZERO, fees: ZERO }));
    return x;
  };
  let periodTx = 0;
  let before = 0;
  for (const row of rows) {
    if (sc.kind === "wallet" && row.wallet !== sc.wallet) continue;
    const touches = [row.sent?.asset, row.received?.asset, row.fee?.asset];
    if (sc.kind === "asset" && !touches.includes(sc.asset)) continue;
    const d = new Date(row.date);
    if (d > r.to) continue;
    const opening = d < r.from;
    opening ? before++ : periodTx++;
    const add = (asset: string, amt: string, field: keyof Agg, sign: 1 | -1) => {
      if (sc.kind === "asset" && asset !== sc.asset) return;
      const a = get(asset);
      const v = new Decimal(amt);
      if (opening) a.opening = a.opening.plus(sign > 0 ? v : v.neg());
      else a[field] = a[field].plus(v);
    };
    if (row.received) add(row.received.asset, row.received.amount, row.type === "transfer_in" ? "tin" : "inflows", 1);
    if (row.sent) add(row.sent.asset, row.sent.amount, row.type === "transfer_out" ? "tout" : "outflows", -1);
    if (row.fee) add(row.fee.asset, row.fee.amount, "fees", -1);
  }

  // What the ledger holds at the end date, from the journal's quantities: the formula must agree with it.
  const held = new Map<string, Decimal>();
  const walletKnown = sc.kind !== "wallet" || books.settings.pooling === "wallet";
  for (const e of c.result.journal) {
    if (e.date > r.to) continue;
    for (const l of e.lines) {
      if (!l.asset || !l.quantity) continue;
      if (!l.account.startsWith(ACCOUNTS.digitalAssets) && !l.account.startsWith(ACCOUNTS.cash)) continue;
      if (sc.kind === "wallet" && !l.account.endsWith(`:${sc.wallet}`)) continue;
      held.set(l.asset, (held.get(l.asset) ?? ZERO).plus(l.quantity));
    }
  }
  const prices = latestPrices(books, r.to);
  const out = [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([asset, a]) => {
      const ending = a.opening.plus(a.inflows).minus(a.outflows).plus(a.tin).minus(a.tout).minus(a.fees);
      const p = asset === c.base ? new Decimal(1) : prices.get(asset)?.price;
      const ledger = held.get(asset) ?? ZERO;
      return {
        asset,
        opening: s(a.opening), inflows: s(a.inflows), outflows: s(a.outflows), transferIn: s(a.tin), transferOut: s(a.tout), fees: s(a.fees),
        ending: s(ending),
        ledger: walletKnown ? s(ledger) : null,
        variance: walletKnown ? s(ending.minus(ledger)) : null,
        price: s(p), priceDate: asset === c.base ? null : prices.get(asset)?.date ?? null,
        marketValue: p ? s(p.mul(ending)) : null,
      };
    });
  const mismatched = out.filter((x) => x.variance !== null && !new Decimal(x.variance).isZero()).length;
  return {
    title: "Balance Report",
    scope: scopeName(sc), from: ymd(r.from), to: ymd(r.to),
    tiles: {
      totalMarketValue: s(sum(out.filter((x) => x.marketValue).map((x) => new Decimal(x.marketValue!)))),
      unpriced: out.filter((x) => !x.marketValue && x.ending !== "0").map((x) => x.asset),
      periodTransactions: periodTx, beforePeriod: before,
      tokens: out.length, withBalance: out.filter((x) => x.ending !== "0").length,
      reconciled: walletKnown ? mismatched === 0 : null, mismatched,
    },
    rows: out,
  };
}

// ---------------------------------------------------------------- Trial balance helpers
function accountBalances(entries: JournalEntry[], rollUp: boolean) {
  const m = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const e of entries)
    for (const l of e.lines) {
      const k = rollUp ? parentAccount(l.account) : l.account;
      const a = m.get(k) ?? { debit: ZERO, credit: ZERO };
      a.debit = a.debit.plus(l.debit);
      a.credit = a.credit.plus(l.credit);
      m.set(k, a);
    }
  return m;
}
const code = (account: string) => account.slice(0, 4);

// ---------------------------------------------------------------- Balance Sheet (at cost, from the journal)
export function balanceSheet(books: Books, sc: Scope, asOf: Date) {
  const c = compute(books);
  const entries = scopedJournal(c, sc).filter((e) => e.date <= asOf);
  const subs = accountBalances(entries, false);
  // For one wallet, count only that wallet's own cash and asset accounts.
  const mine = (a: string) => sc.kind !== "wallet" || a.endsWith(`:${sc.wallet}`);
  const bal = (pred: (a: string) => boolean) => sum([...subs].filter(([a]) => pred(a)).map(([, v]) => v.debit.minus(v.credit)));

  const prices = latestPrices(books, asOf);
  const perAsset = new Map<string, { qty: Decimal; cost: Decimal }>();
  for (const e of entries)
    for (const l of e.lines)
      if (l.account.startsWith(ACCOUNTS.digitalAssets) && l.asset) {
        if (sc.kind === "wallet" && books.settings.pooling === "wallet" && !l.account.endsWith(`:${sc.wallet}`)) continue;
        const x = perAsset.get(l.asset) ?? { qty: ZERO, cost: ZERO };
        x.qty = x.qty.plus(l.quantity ?? ZERO);
        x.cost = x.cost.plus(l.debit).minus(l.credit);
        perAsset.set(l.asset, x);
      }
  const crypto = [...perAsset]
    .filter(([, x]) => !x.qty.isZero() || !x.cost.isZero())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([asset, x]) => {
      const p = prices.get(asset)?.price;
      return { asset, quantity: s(x.qty), cost: s(x.cost), marketValue: p ? s(p.mul(x.qty)) : null };
    });
  const cryptoCost = sc.kind === "asset" ? sum(crypto.map((x) => new Decimal(x.cost!))) : bal((a) => a.startsWith(ACCOUNTS.digitalAssets) && mine(a));
  const cash = sc.kind === "asset" ? ZERO : bal((a) => a.startsWith(ACCOUNTS.cash) && mine(a));
  const totalAssets = cryptoCost.plus(cash);
  // 1900 Crypto Clearing carries money and coins brought in or taken out: the owner's net contributions.
  const contributions = bal((a) => a.startsWith(ACCOUNTS.clearing)).neg();
  const retained = bal((a) => /^[4-9]/.test(a)).neg();
  const totalEquity = contributions.plus(retained);
  const priced = crypto.filter((x) => x.marketValue);
  const mv = sum(priced.map((x) => new Decimal(x.marketValue!)));
  const pricedCost = sum(priced.map((x) => new Decimal(x.cost!)));
  return {
    title: "Balance Sheet",
    scope: scopeName(sc), asOf: ymd(asOf),
    assets: { crypto, cryptoCost: s(cryptoCost), cash: s(cash), total: s(totalAssets) },
    equity: { contributions: s(contributions), retained: s(retained), total: s(totalEquity) },
    // Equity only exists for the whole books; for one wallet or asset there is nothing to check against.
    check: sc.kind === "all" ? { balanced: totalAssets.minus(totalEquity).isZero(), difference: s(totalAssets.minus(totalEquity)) } : null,
    memo: {
      marketValue: s(mv),
      unrealized: s(mv.minus(pricedCost)),
      unpriced: crypto.filter((x) => !x.marketValue).map((x) => x.asset),
    },
    partial: sc.kind !== "all",
  };
}

// ---------------------------------------------------------------- Profit & Loss
export function profitAndLoss(books: Books, sc: Scope, r: Range) {
  const c = compute(books);
  const entries = scopedJournal(c, sc).filter((e) => inRange(e.date, r));
  const ids = new Set(entries.map((e) => e.txId));
  const incomeBy = new Map<string, Decimal>();
  for (const x of c.result.income)
    if (ids.has(x.txId)) incomeBy.set(x.label, (incomeBy.get(x.label) ?? ZERO).plus(x.value));
  const top = accountBalances(entries, true);
  const credit = (acct: string) => {
    const a = top.get(acct);
    return a ? a.credit.minus(a.debit) : ZERO;
  };
  const debit = (acct: string) => credit(acct).neg();
  const income = [...incomeBy].map(([label, v]) => ({ name: `Crypto income: ${label}`, amount: s(v) }));
  const totalIncome = credit(ACCOUNTS.income);
  const expenses = [
    { name: "Transaction Fees (6100)", amount: debit(ACCOUNTS.fees) },
    { name: "Lost and Gifted Digital Assets (6200)", amount: debit(ACCOUNTS.lostGifted) },
    { name: "Digital Asset Payments (6300)", amount: debit(ACCOUNTS.payments) },
  ].filter((x) => !x.amount.isZero());
  const totalExpenses = sum(expenses.map((x) => x.amount));
  const gains = sum(c.result.disposals.filter((x) => ids.has(x.txId) && x.gain.gt(0)).map((x) => x.gain));
  const losses = sum(c.result.disposals.filter((x) => ids.has(x.txId) && x.gain.lt(0)).map((x) => x.gain)).neg();
  const operating = totalIncome.minus(totalExpenses);

  // Activity on the categories the user assigned (Categories page), for the period.
  const accounts = new Map(books.accounts.map((a) => [a.code, a]));
  const rows = transactionRows(books, c).filter((x) => x.category && inRange(new Date(x.date), r) && ids.has(entryTxIdFor(x.id, c)));
  const activity = rows.map((x) => ({
    date: x.date, account: `${x.category} ${accounts.get(x.category!)?.name ?? ""}`.trim(), group: accounts.get(x.category!)?.group ?? null,
    type: x.type, asset: x.asset, amount: x.received?.amount ?? x.sent?.amount ?? null, value: x.value,
  }));
  return {
    title: "Profit & Loss",
    scope: scopeName(sc), from: ymd(r.from), to: ymd(r.to),
    income, totalIncome: s(totalIncome),
    expenses: expenses.map((x) => ({ name: x.name, amount: s(x.amount) })), totalExpenses: s(totalExpenses),
    operatingIncome: s(operating),
    otherIncome: s(gains), otherExpenses: s(losses),
    netIncome: s(operating.plus(gains).minus(losses)),
    check: s(credit(ACCOUNTS.realizedGain)),
    activity,
  };
}
/** The engine id a saved transaction ended up under (matched transfers are merged as "out+in"). */
function entryTxIdFor(id: string, c: Computed): string {
  for (const m of c.matches) if (m.withdrawalId === id || m.depositId === id) return `${m.withdrawalId}+${m.depositId}`;
  return id;
}

// ---------------------------------------------------------------- Trial Balance & Ledger
export function trialBalanceLedger(books: Books, sc: Scope, r: Range) {
  const c = compute(books);
  const entries = scopedJournal(c, sc).filter((e) => e.date <= r.to);
  const top = accountBalances(entries, true);
  const trial = [...top].sort(([a], [b]) => a.localeCompare(b)).map(([account, v]) => ({
    account, debit: s(v.debit), credit: s(v.credit), balance: s(v.debit.minus(v.credit)),
  }));
  const td = sum([...top.values()].map((v) => v.debit));
  const tc = sum([...top.values()].map((v) => v.credit));
  const ledger = [...top.keys()].sort().map((account) => {
    let run = ZERO;
    const lines: { date: string; memo: string; token: string | null; type: string; debit: string; credit: string; balance: string; sub: string }[] = [];
    for (const e of entries)
      for (const l of e.lines)
        if (parentAccount(l.account) === account) {
          run = run.plus(l.debit).minus(l.credit);
          if (e.date >= r.from)
            lines.push({ date: e.date.toISOString(), memo: l.memo ?? e.description, token: l.asset ?? null, type: e.kind,
              debit: l.debit.toString(), credit: l.credit.toString(), balance: run.toString(), sub: l.account });
        }
    const v = top.get(account)!;
    return { account, debit: s(v.debit), credit: s(v.credit), balance: s(v.debit.minus(v.credit)), lines };
  });
  return {
    title: "Trial Balance & Ledger",
    scope: scopeName(sc), from: ymd(r.from), to: ymd(r.to),
    entries: entries.length, accounts: trial.length,
    trial, totals: { debit: s(td), credit: s(tc), balanced: td.eq(tc) },
    ledger,
  };
}

// ---------------------------------------------------------------- Journal Entry Report / Journal page
function entryView(e: JournalEntry, hashes: Map<string, string>) {
  return {
    id: e.id, date: e.date.toISOString(), kind: e.kind, memo: e.description,
    ref: e.txId.split("+").map((id) => hashes.get(id)).find(Boolean) ?? null,
    debit: s(sum(e.lines.map((l) => l.debit))), credit: s(sum(e.lines.map((l) => l.credit))),
    lines: e.lines.map((l) => ({ account: l.account, debit: s(l.debit), credit: s(l.credit), asset: l.asset ?? null, quantity: s(l.quantity), memo: l.memo ?? null })),
  };
}
export function journalReport(books: Books, sc: Scope, r: Range) {
  const c = compute(books);
  const hashes = new Map(books.transactions.filter((t) => t.txHash).map((t) => [t.id, t.txHash!]));
  const entries = scopedJournal(c, sc).filter((e) => inRange(e.date, r)).map((e) => entryView(e, hashes));
  const d = sum(entries.map((e) => new Decimal(e.debit!)));
  const cr = sum(entries.map((e) => new Decimal(e.credit!)));
  return { title: "Journal Entry Report", scope: scopeName(sc), from: ymd(r.from), to: ymd(r.to), entries: entries.reverse(), totals: { debit: s(d), credit: s(cr), balanced: d.eq(cr) } };
}

export function journalPage(books: Books) {
  const c = compute(books);
  const hashes = new Map(books.transactions.filter((t) => t.txHash).map((t) => [t.id, t.txHash!]));
  const entries = c.result.journal.map((e) => entryView(e, hashes));
  const d = sum(entries.map((e) => new Decimal(e.debit!)));
  const cr = sum(entries.map((e) => new Decimal(e.credit!)));
  const unbalanced = entries.filter((e) => e.debit !== e.credit).length;
  const byAccount = new Map<string, { date: string; memo: string; sub: string; asset: string | null; quantity: string | null; debit: string; credit: string }[]>();
  for (const e of c.result.journal)
    for (const l of e.lines) {
      const k = parentAccount(l.account);
      byAccount.set(k, [...(byAccount.get(k) ?? []), { date: e.date.toISOString(), memo: l.memo ?? e.description, sub: l.account, asset: l.asset ?? null,
        quantity: s(l.quantity), debit: l.debit.toString(), credit: l.credit.toString() }]);
    }
  return {
    count: entries.length, debit: s(d), credit: s(cr), balanced: d.eq(cr) && unbalanced === 0, unbalanced,
    accounts: byAccount.size,
    entries: entries.reverse(),
    byAccount: [...byAccount].sort(([a], [b]) => a.localeCompare(b)).map(([account, lines]) => ({
      account, lines,
      debit: s(sum(lines.map((l) => new Decimal(l.debit)))), credit: s(sum(lines.map((l) => new Decimal(l.credit)))),
      balance: s(sum(lines.map((l) => new Decimal(l.debit).minus(l.credit)))),
    })),
  };
}

// ---------------------------------------------------------------- Categorized Transactions
export function categorizedReport(books: Books) {
  const rows = transactionRows(books).filter((r) => r.category);
  const acc = new Map(books.accounts.map((a) => [a.code, a]));
  const con = new Map(books.contacts.map((c) => [c.id, c]));
  const group = (key: (r: (typeof rows)[number]) => string | null, name: (k: string) => string) => {
    const m = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = key(r) ?? "";
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return [...m].map(([k, list]) => ({
      key: k, name: k ? name(k) : "(no contact)", transactions: list.length,
      value: s(sum(list.filter((x) => x.value).map((x) => new Decimal(x.value!)))),
      rows: list.reverse().map((x) => ({ date: x.date, type: x.type, wallet: x.wallet, asset: x.asset, sent: x.sent, received: x.received, value: x.value, description: x.description })),
    })).sort((a, b) => a.name.localeCompare(b.name));
  };
  return {
    title: "Categorized Transactions",
    tiles: {
      categorized: rows.length,
      categories: new Set(rows.map((r) => r.category)).size,
      contacts: new Set(rows.map((r) => r.contactId).filter(Boolean)).size,
      value: s(sum(rows.filter((r) => r.value).map((r) => new Decimal(r.value!)))),
    },
    byCategory: group((r) => r.category, (k) => `${k} ${acc.get(k)?.name ?? ""}`.trim()),
    byContact: group((r) => r.contactId, (k) => con.get(k)?.name ?? "(deleted contact)"),
  };
}

// ---------------------------------------------------------------- Raw Data / Processed Data
/** Wallet and token filters for the Raw Data and Processed Data reports; either can be left out for "All". */
export interface DataFilter {
  wallet?: string;
  token?: string;
}
/** The old single "View by" scope still works, as a wallet or a token filter. */
export function dataFilter(scope?: string, wallet?: string, token?: string): DataFilter {
  const sc = parseScope(scope);
  return {
    wallet: wallet || (sc.kind === "wallet" ? sc.wallet : undefined),
    token: token?.toUpperCase() || (sc.kind === "asset" ? sc.asset : undefined),
  };
}
const filterName = (f: DataFilter) =>
  f.wallet && f.token ? `${f.wallet} · ${f.token} only` : f.wallet ? f.wallet : f.token ? `${f.token} only` : "All wallets, all tokens";

/** Transactions saved in the books that match the filters and period, oldest first. */
function filteredStored(books: Books, f: DataFilter, r: Range) {
  return [...books.transactions]
    .filter((t) => {
      if (!inRange(new Date(t.date), r)) return false;
      if (f.wallet && t.wallet !== f.wallet) return false;
      if (f.token && ![t.sent?.asset, t.received?.asset, t.fee?.asset].includes(f.token)) return false;
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
}

/** Every wallet and token in the books, for the filter dropdowns. */
function filterChoices(books: Books) {
  return {
    wallets: [...new Set([...books.wallets.map((w) => w.name), ...books.transactions.map((t) => t.wallet)])].sort((a, b) => a.localeCompare(b)),
    tokens: [...new Set(books.transactions.flatMap((t) => [t.sent?.asset, t.received?.asset, t.fee?.asset]).filter((a): a is string => !!a))].sort(),
  };
}

const SOURCE_NAMES: Record<string, string> = { csv: "CSV import", chain: "Blockchain import", manual: "Typed in" };

/**
 * Raw Data: every transaction exactly as it was imported or typed in. No classification,
 * prices, categories or matching: the fields the books saved, untouched.
 */
export function rawDataReport(books: Books, f: DataFilter, r: Range) {
  const list = filteredStored(books, f, r);
  const bySource = new Map<string, number>();
  for (const t of list) bySource.set(t.source, (bySource.get(t.source) ?? 0) + 1);
  return {
    title: "Raw Data",
    scope: filterName(f), wallet: f.wallet ?? null, token: f.token ?? null, choices: filterChoices(books), from: ymd(r.from), to: ymd(r.to),
    tiles: {
      transactions: list.length,
      wallets: new Set(list.map((t) => t.wallet)).size,
      batches: new Set(list.map((t) => t.batch).filter(Boolean)).size,
      sources: [...bySource].map(([k, n]) => ({ source: SOURCE_NAMES[k] ?? k, count: n })),
    },
    rows: list.map((t) => ({
      id: t.id,
      date: t.date,
      wallet: t.wallet,
      source: SOURCE_NAMES[t.source] ?? t.source,
      batch: t.batch ?? null,
      txHash: t.txHash ?? null,
      description: t.description ?? null,
      sent: t.sent ?? null,
      received: t.received ?? null,
      fee: t.fee ?? null,
      value: t.value ?? null,
      label: t.label ?? null,
      addedAt: t.createdAt,
      editedAt: t.updatedAt && t.updatedAt !== t.createdAt ? t.updatedAt : null,
    })),
  };
}

/**
 * Processed Data: the same transactions after the engine has worked on them: type, transfer
 * matching, category, contact, USD price and value, cost basis, gain or loss, and warnings.
 */
export function processedDataReport(books: Books, f: DataFilter, r: Range) {
  const c = compute(books);
  const ids = new Set(filteredStored(books, f, r).map((t) => t.id));
  const rows = transactionRows(books, c).filter((x) => ids.has(x.id));
  const acc = new Map(books.accounts.map((a) => [a.code, a.name]));
  const con = new Map(books.contacts.map((x) => [x.id, x.name]));
  type G = { proceeds: Decimal; cost: Decimal; gain: Decimal; terms: Set<string>; missing: boolean };
  const disp = new Map<string, G>();
  for (const x of c.result.disposals) {
    // A matched transfer is one merged record "out+in": its fee disposal belongs to the sending side only.
    const parts = x.txId.split("+");
    const id = parts.find((p) => c.transferIds.get(p) === "out") ?? parts[0]!;
    const g = disp.get(id) ?? { proceeds: ZERO, cost: ZERO, gain: ZERO, terms: new Set<string>(), missing: false };
    g.proceeds = g.proceeds.plus(x.proceeds);
    g.cost = g.cost.plus(x.costBasis);
    g.gain = g.gain.plus(x.gain);
    g.terms.add(x.term);
    g.missing ||= x.missingBasis;
    disp.set(id, g);
  }
  // With a token picked, the running balance is that token's balance in the wallet after each row.
  const tokenBal = new Map<string, Decimal>();
  if (f.token) {
    const run = new Map<string, Decimal>();
    const sorted = [...books.transactions].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
    for (const t of sorted) {
      let v = run.get(t.wallet) ?? ZERO;
      if (t.received?.asset === f.token) v = v.plus(t.received.amount);
      if (t.sent?.asset === f.token) v = v.minus(t.sent.amount);
      if (t.fee?.asset === f.token) v = v.minus(t.fee.amount);
      run.set(t.wallet, v);
      tokenBal.set(t.id, v);
    }
  }
  const out = rows.map((x) => {
    const g = disp.get(x.id);
    return {
      id: x.id,
      date: x.date,
      wallet: x.wallet,
      type: x.type,
      category: x.category ? `${x.category} ${acc.get(x.category) ?? ""}`.trim() : null,
      contact: x.contactId ? con.get(x.contactId) ?? "(deleted contact)" : null,
      asset: x.asset,
      sent: x.sent,
      received: x.received,
      fee: x.fee,
      price: x.price,
      value: x.value,
      feeValue: x.feeValue,
      proceeds: g ? s(g.proceeds) : null,
      costBasis: g ? s(g.cost) : null,
      gain: g ? s(g.gain) : null,
      term: g ? [...g.terms].join(" + ") : null,
      runningBalance: f.token ? s(tokenBal.get(x.id)) : x.runningBalance,
      balanceAsset: f.token ?? x.asset,
      status: x.status,
      warnings: [...x.warnings, ...(g?.missing ? ["Not enough earlier purchases: a zero cost basis was assumed"] : [])],
    };
  });
  const total = (pick: (o: (typeof out)[number]) => string | null) => s(sum(out.map(pick).filter((v): v is string => !!v).map((v) => new Decimal(v))));
  return {
    title: "Processed Data",
    scope: filterName(f), wallet: f.wallet ?? null, token: f.token ?? null, choices: filterChoices(books), from: ymd(r.from), to: ymd(r.to),
    tiles: {
      transactions: out.length,
      value: total((o) => o.value),
      gain: total((o) => o.gain),
      costBasis: total((o) => o.costBasis),
      priceNeeded: out.filter((o) => o.status.priceNeeded).length,
      uncategorized: out.filter((o) => !o.status.categorized).length,
      review: out.filter((o) => o.status.review).length,
    },
    rows: out,
  };
}

// ---------------------------------------------------------------- Tax Engine
export function taxEngine(books: Books, method: CostBasisMethod, year?: number) {
  const c = compute(books, method);
  const years = [...new Set(c.result.disposals.map((x) => x.disposedAt.getUTCFullYear()))].sort();
  const y = year ?? (years.length ? years[years.length - 1]! : new Date().getUTCFullYear());
  const ds = c.result.disposals.filter((x) => x.disposedAt.getUTCFullYear() === y);
  const part = (term: "short" | "long", gains: boolean) =>
    s(sum(ds.filter((x) => x.term === term && (gains ? x.gain.gt(0) : x.gain.lt(0))).map((x) => x.gain)));
  const months = Array.from({ length: 12 }, (_, m) => {
    const list = ds.filter((x) => x.disposedAt.getUTCMonth() === m);
    return { month: m + 1, disposals: list.length, gain: s(sum(list.map((x) => x.gain))) };
  });
  const prices = latestPrices(books);
  const source = new Map(transactionRows(books, c).map((r) => [r.id, r.type]));
  const lots = c.result.openLots
    .filter((l) => l.amount.gt(0))
    .sort((a, b) => a.acquiredAt.getTime() - b.acquiredAt.getTime())
    .map((l) => {
      const p = prices.get(l.asset)?.price;
      const mv = p ? p.mul(l.amount) : undefined;
      return {
        acquired: l.acquiredAt.toISOString(), asset: l.asset, wallet: l.wallet, remaining: s(l.amount),
        costPerUnit: s(l.costBasis.div(l.amount)), costBasis: s(l.costBasis), marketValue: s(mv), unrealized: s(mv?.minus(l.costBasis)),
        type: source.get(l.sourceTxId.split("+")[0]!) ?? null,
      };
    });

  // Wash sales (information only: US wash-sale rules don't currently apply to crypto held as property).
  const buys = c.result.journal.flatMap((e) =>
    e.lines.filter((l) => l.account.startsWith(ACCOUNTS.digitalAssets) && l.quantity?.gt(0) && !["transfer"].includes(e.kind)).map((l) => ({ date: e.date, asset: l.asset!, qty: l.quantity!, txId: e.txId })),
  );
  const wash = ds
    .filter((x) => x.gain.lt(0))
    .map((x) => {
      const near = buys.filter((b) => b.asset === x.asset && b.txId !== x.txId && Math.abs(b.date.getTime() - x.disposedAt.getTime()) <= 30 * DAY && b.date.getTime() !== x.acquiredAt.getTime());
      return near.length
        ? { date: x.disposedAt.toISOString(), asset: x.asset, quantity: s(x.amount), loss: s(x.gain), repurchases: near.map((b) => ({ date: b.date.toISOString(), quantity: s(b.qty) })) }
        : null;
    })
    .filter(Boolean);

  return {
    method, jurisdiction: books.settings.jurisdiction, year: y, years: [...new Set([...years, y])].sort(),
    tiles: { shortTermGains: part("short", true), shortTermLosses: part("short", false), longTermGains: part("long", true), longTermLosses: part("long", false) },
    summary: {
      proceeds: s(sum(ds.map((x) => x.proceeds))), costBasis: s(sum(ds.map((x) => x.costBasis))), net: s(sum(ds.map((x) => x.gain))),
      shortTerm: s(sum(ds.filter((x) => x.term === "short").map((x) => x.gain))), longTerm: s(sum(ds.filter((x) => x.term === "long").map((x) => x.gain))),
      missingBasis: ds.filter((x) => x.missingBasis).length,
      months,
    },
    disposals: ds.map((x) => ({
      date: x.disposedAt.toISOString(), acquired: x.acquiredAt.toISOString(), asset: x.asset, wallet: x.wallet, quantity: s(x.amount),
      proceeds: s(x.proceeds), costBasis: s(x.costBasis), gain: s(x.gain), holdDays: Math.floor((x.disposedAt.getTime() - x.acquiredAt.getTime()) / DAY),
      term: x.term, missingBasis: x.missingBasis,
    })),
    openLots: lots,
    washSales: wash,
  };
}

// ---------------------------------------------------------------- CSV downloads
const m2 = (v: unknown) => (v === null || v === undefined || v === "" ? "" : new Decimal(v as string).toFixed(2));

export function reportCsv(name: string, data: ReturnType<typeof balanceReport> | ReturnType<typeof taxEngine> | unknown): string | null {
  const d = data as Record<string, any>;
  switch (name) {
    case "balance":
      return toCsv(["Token", "Opening", "Inflows", "Outflows", "Transfer In", "Transfer Out", "Fees", "Ending Balance", "Ledger", "Variance", "Price", "Market Value"],
        d.rows.map((r: any) => [r.asset, r.opening, r.inflows, r.outflows, r.transferIn, r.transferOut, r.fees, r.ending, r.ledger, r.variance, r.price, r.marketValue]));
    case "balance-sheet":
      return toCsv(["Section", "Line", "Quantity", "Cost", "Market Value"], [
        ...d.assets.crypto.map((x: any) => ["Assets", `Digital asset: ${x.asset}`, x.quantity, x.cost, x.marketValue]),
        ["Assets", "Total digital assets (cost)", "", d.assets.cryptoCost, d.memo.marketValue],
        ["Assets", "Cash & cash equivalents", "", d.assets.cash, ""],
        ["Assets", "Total assets", "", d.assets.total, ""],
        ["Equity", "Net contributions", "", d.equity.contributions, ""],
        ["Equity", "Retained earnings / net income", "", d.equity.retained, ""],
        ["Equity", "Total equity", "", d.equity.total, ""],
      ]);
    case "pnl":
      return toCsv(["Section", "Line", "Amount"], [
        ...d.income.map((x: any) => ["Income", x.name, x.amount]), ["Income", "Total income", d.totalIncome],
        ...d.expenses.map((x: any) => ["Operating expenses", x.name, x.amount]), ["Operating expenses", "Total operating expenses", d.totalExpenses],
        ["", "Operating income", d.operatingIncome], ["Other income", "Realized gains", d.otherIncome], ["Other expenses", "Realized losses", d.otherExpenses],
        ["", "Net income", d.netIncome],
      ]);
    case "trial":
      return toCsv(["Account", "Debit", "Credit", "Balance"], [...d.trial.map((x: any) => [x.account, x.debit, x.credit, x.balance]), ["TOTAL", d.totals.debit, d.totals.credit, ""]]);
    case "journal":
      return toCsv(["Date", "Ref", "Type", "Memo", "Account", "Asset", "Quantity", "Debit", "Credit"],
        d.entries.flatMap((e: any) => e.lines.map((l: any) => [e.date.slice(0, 10), e.ref ?? e.id, e.kind, l.memo ?? e.memo, l.account, l.asset, l.quantity, l.debit, l.credit])));
    case "categories":
      return toCsv(["Category", "Date", "Type", "Wallet", "Asset", "Sent", "Received", "Value", "Description"],
        d.byCategory.flatMap((g: any) => g.rows.map((r: any) => [g.name, r.date.slice(0, 10), r.type, r.wallet, r.asset,
          r.sent ? `${r.sent.amount} ${r.sent.asset}` : "", r.received ? `${r.received.amount} ${r.received.asset}` : "", r.value, r.description])));
    case "raw-data":
      return toCsv(["Date", "Wallet", "Source", "Import batch", "Transaction hash", "Description", "Sent amount", "Sent asset", "Received amount", "Received asset", "Fee amount", "Fee asset", "Value as imported", "Label", "Added at", "Edited at"],
        d.rows.map((x: any) => [x.date, x.wallet, x.source, x.batch, x.txHash, x.description, x.sent?.amount, x.sent?.asset, x.received?.amount, x.received?.asset,
          x.fee?.amount, x.fee?.asset, x.value, x.label, x.addedAt, x.editedAt]));
    case "processed-data":
      return toCsv(["Date", "Wallet", "Type", "Category", "Contact", "Asset", "Sent", "Received", "Fee", "Price (USD)", "Value (USD)", "Fee value (USD)",
        "Proceeds (USD)", "Cost basis (USD)", "Gain or loss (USD)", "Term", "Running balance", "Warnings"],
        d.rows.map((x: any) => [x.date, x.wallet, x.type, x.category, x.contact, x.asset, x.sent ? `${x.sent.amount} ${x.sent.asset}` : "",
          x.received ? `${x.received.amount} ${x.received.asset}` : "", x.fee ? `${x.fee.amount} ${x.fee.asset}` : "", x.price, x.value, x.feeValue,
          x.proceeds, x.costBasis, x.gain, x.term, x.runningBalance, x.warnings.join("; ")]));
    case "disposals":
      return toCsv(["Description", "Date acquired", "Date sold", "Proceeds", "Cost basis", "Gain or loss", "Term", "Holding days", "Wallet", "Missing basis"],
        d.disposals.map((x: any) => [`${x.quantity} ${x.asset}`, x.acquired.slice(0, 10), x.date.slice(0, 10), m2(x.proceeds), m2(x.costBasis), m2(x.gain), x.term, x.holdDays, x.wallet, x.missingBasis ? "yes" : ""]));
    case "lots":
      return toCsv(["Acquired", "Asset", "Wallet", "Remaining", "Cost per unit", "Cost basis", "Market value", "Unrealized", "Type"],
        d.openLots.map((x: any) => [x.acquired.slice(0, 10), x.asset, x.wallet, x.remaining, m2(x.costPerUnit), m2(x.costBasis), m2(x.marketValue), m2(x.unrealized), x.type]));
  }
  return null;
}
