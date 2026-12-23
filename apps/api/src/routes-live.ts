import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Decimal, ZERO, holdings, sum, toCsv } from "@cryptoledger/core";
import { parseCsvRecords } from "@cryptoledger/importers";
import { compute, latestPrices, transactionRows } from "./books.js";
import { cmcCloses, coinbaseCloses, readWallet, readable, type Fetch } from "./live.js";
import { evmHistory, type KeyStore, type SpamLeg } from "./evm-history.js";
import { EVM_RPC } from "./live.js";
import { llamaCloses, llamaCoins } from "./defillama.js";
import { spamReason, trustedKeys } from "./spam.js";
import { bookQuantityAt } from "./recon.js";
import { balanceCheck, walletRows } from "./balance-check.js";
import { DEFI_KINDS, PRICE_SOURCES, newId, type BookStore, type Books, type DefiLine, type Wallet } from "./store.js";

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
const DAY = 86_400_000;
/** Optional days for Import history (UTC); an empty string means no limit on that side. */
const Day = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2024-03-12").refine((d) => !Number.isNaN(Date.parse(d)), "Not a real date")]);
const HistoryRange = z.object({ from: Day.optional(), to: Day.optional() });
/** Automatic fetching leaves out the newest minutes, so Etherscan has listed every part of a transaction. */
const SETTLE = 10 * 60_000;
/** Automatic fetching doesn't ask again for a wallet read less than this long ago. */
const RECHECK = 5 * 60_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Live prices and balances (public APIs, on request only), DeFi Positions and Integrations. */
export function registerLiveRoutes(app: FastifyInstance, store: BookStore, f: Fetch, keys: KeyStore, opts: { pause?: number } = {}) {
  const B = () => store.books;
  const done = <T>(v: T) => {
    store.save();
    return v;
  };

  // ---------------- Get prices (Coinbase, CoinMarketCap or DefiLlama daily prices) ----------------
  const SOURCE_NAMES = { coinbase: "Coinbase Exchange", coinmarketcap: "CoinMarketCap", defillama: "DefiLlama" } as const;
  app.post("/api/prices/fetch", async (req) => {
    const b = B();
    const { source } = z.object({ source: z.enum(PRICE_SOURCES).optional() }).parse(req.body ?? {});
    const from = source ?? b.settings.priceSource ?? "coinbase";
    const cmcKey = keys.get("coinmarketcap");
    if (from === "coinmarketcap" && !cmcKey) throw new HttpError(400, "Add your free CoinMarketCap API key first (Settings → API keys)");
    const today = ymd(new Date());
    const yesterday = ymd(new Date(Date.now() - DAY));
    const have = new Set(b.prices.map((p) => `${p.asset}|${p.date}`));
    const want = new Map<string, Set<string>>();
    const add = (asset: string, day: string) => {
      if (asset === b.settings.baseCurrency || day >= today || have.has(`${asset}|${day}`)) return;
      want.set(asset, (want.get(asset) ?? new Set()).add(day));
    };
    // Every transaction that needs a price, on its own UTC day.
    for (const r of transactionRows(b)) if (r.status.priceNeeded && r.asset) add(r.asset, r.date.slice(0, 10));
    // Yesterday's close for everything held, for current valuations.
    for (const h of holdings(compute(b).result)) if (h.amount.gt(0)) add(h.asset, yesterday);

    const fetchDays = async (asset: string, days: string[]) => {
      if (from === "coinmarketcap") {
        const r = await cmcCloses(f, cmcKey!, asset, days);
        return { ...r, label: `CoinMarketCap daily quote, UTC${r.coin ? `: ${r.coin}` : ""}` };
      }
      if (from === "defillama") {
        const r = await llamaCloses(f, asset, llamaCoins(asset, b.tokenContracts), days);
        return { ...r, label: `DefiLlama, end of day UTC${r.coin ? `: ${r.coin}` : ""}` };
      }
      return { ...(await coinbaseCloses(f, asset, days)), label: "Coinbase Exchange (daily close, UTC)" };
    };
    const results: { asset: string; recorded: number; missing: { day: string; why: string }[] }[] = [];
    for (const [asset, days] of want) {
      const { label, ...r } = await fetchDays(asset, [...days]);
      for (const [day, price] of r.closes) b.prices.push({ asset, date: day, price, source: label.slice(0, 80) });
      results.push({ asset, recorded: r.closes.size, missing: r.missing });
    }
    const recorded = results.reduce((n, r) => n + r.recorded, 0);
    if (recorded) store.audit("import", "price", `Fetched ${recorded} daily prices from ${SOURCE_NAMES[from]}`);
    return done({ source: from, asked: [...want.values()].reduce((n, s) => n + s.size, 0), recorded, results });
  });

  // ---------------- Wallet balances (on-chain, read-only) ----------------
  const checkWallet = async (w: Wallet) => {
    // Fake look-alike tokens (a "USDC" that isn't the official contract) are never read into balances.
    const trusted = trustedKeys(B().trustedTokens);
    const extra = B().tokenContracts.filter((c) => c.network === w.network && !spamReason({ network: c.network, symbol: c.symbol, contract: c.address }, trusted));
    const { balances, source } = await readWallet(f, w.network, w.address, extra);
    const at = new Date().toISOString();
    B().walletBalances = B().walletBalances.filter((x) => x.wallet !== w.name);
    // Tokens at 0 are only kept when the books hold them in this wallet (so a difference shows).
    const inBooks = new Set(B().transactions.filter((t) => t.wallet === w.name).flatMap((t) => [t.sent?.asset, t.received?.asset, t.fee?.asset]));
    const kept = balances.filter((x, i) => i === 0 || !new Decimal(x.quantity).isZero() || inBooks.has(x.asset));
    for (const x of kept) B().walletBalances.push({ wallet: w.name, asset: x.asset, quantity: x.quantity, at, source });
    store.audit("read", "wallet balance", `Read ${w.name} on ${w.network}: ${kept.map((x) => `${x.quantity} ${x.asset}`).join(", ") || "no balances"}`);
    return walletRows(B(), w.name);
  };
  app.post<{ Params: { id: string } }>("/api/wallets/:id/check", async (req) => {
    const w = B().wallets.find((x) => x.id === req.params.id);
    if (!w) throw new HttpError(404, "Connection not found");
    const ok = readable(w.network, w.address);
    if (!ok.ok) throw new HttpError(400, ok.why);
    return done({ wallet: w.name, rows: await checkWallet(w) });
  });
  // Balance check: blockchain against software, per token, with hints where they differ (no network call).
  app.get<{ Params: { id: string } }>("/api/wallets/:id/compare", async (req) => {
    const w = B().wallets.find((x) => x.id === req.params.id);
    if (!w) throw new HttpError(404, "Connection not found");
    return { ...balanceCheck(B(), w.name), network: w.network, address: w.address, readable: readable(w.network, w.address), canImportHistory: w.network in EVM_RPC };
  });
  // Balance check for every wallet at once, for the Dashboard (no network call: uses the last reading).
  app.get("/api/balance-check", async () => {
    const wallets = B().wallets.map((w) => {
      const c = balanceCheck(B(), w.name);
      return { id: w.id, name: w.name, network: w.network, readable: readable(w.network, w.address), readAt: c.readAt, summary: c.summary, tokens: c.tokens.map((t) => ({ asset: t.asset, blockchain: t.blockchain, software: t.software, difference: t.difference, verdict: t.verdict })) };
    });
    const sum = (k: "matched" | "different" | "notRead") => wallets.reduce((n, w) => n + w.summary[k], 0);
    return {
      wallets,
      totals: { matched: sum("matched"), different: sum("different"), notRead: sum("notRead"), checked: wallets.filter((w) => w.readAt).length, checkable: wallets.filter((w) => w.readable.ok).length },
      tolerance: B().settings.reconTolerance,
    };
  });
  app.post("/api/wallets/refresh", async () => {
    const out: { wallet: string; ok: boolean; error?: string; skipped?: string }[] = [];
    for (const w of B().wallets) {
      const ok = readable(w.network, w.address);
      if (!ok.ok) {
        out.push({ wallet: w.name, ok: false, skipped: ok.why });
        continue;
      }
      try {
        await checkWallet(w);
        out.push({ wallet: w.name, ok: true });
      } catch (e) {
        out.push({ wallet: w.name, ok: false, error: (e as Error).message });
      }
    }
    return done({ results: out });
  });
  app.get("/api/wallets/balances", async () => ({
    readable: Object.fromEntries(B().wallets.map((w) => [w.id, readable(w.network, w.address)])),
    rows: B().wallets.flatMap((w) => walletRows(B(), w.name)),
    tolerance: B().settings.reconTolerance,
    evmNetworks: Object.keys(EVM_RPC),
    // Up to when each wallet's history was read, for wallets whose new transactions are fetched automatically.
    autoFetch: B().settings.autoFetch === false || !keys.get("etherscan") ? {} : Object.fromEntries(B().wallets.filter((w) => w.network in EVM_RPC && readable(w.network, w.address).ok).map((w) => [w.id, historyBase(w)])),
  }));

  // ---------------- EVM history (Etherscan API V2, needs a free API key) ----------------
  const KEY_NAMES = { etherscan: "Etherscan", coinmarketcap: "CoinMarketCap" } as const;
  const allKeys = () => ({ etherscan: keys.masked("etherscan"), coinmarketcap: keys.masked("coinmarketcap") });
  app.get("/api/keys", async () => allKeys());
  app.put("/api/keys", async (req) => {
    const key = z.union([z.null(), z.string().trim().regex(/^[A-Za-z0-9-]{20,64}$/, "That doesn't look like an API key")]).optional();
    const b = z.object({ etherscan: key, coinmarketcap: key }).parse(req.body);
    for (const k of Object.keys(KEY_NAMES) as (keyof typeof KEY_NAMES)[]) {
      if (b[k] === undefined) continue;
      keys.set(k, b[k]);
      store.audit("update", "api key", b[k] ? `Saved the ${KEY_NAMES[k]} API key` : `Removed the ${KEY_NAMES[k]} API key`);
    }
    store.save();
    return allKeys();
  });
  /** The time automatic fetching continues from: the last read, or the newest imported transaction. */
  const historyBase = (w: Wallet): string | null => {
    const read = B().historyRead[w.id];
    if (read !== undefined) return read;
    return B().transactions.reduce<string | null>((m, t) => (t.wallet === w.name && t.source === "chain" && (!m || t.date > m) ? t.date : m), null);
  };
  /**
   * Reads a wallet's history from Etherscan and books what isn't there yet. With `since`, only
   * transactions from that moment on are added, leaving out the last few minutes (see SETTLE).
   */
  const importHistory = async (w: Wallet, key: string, range: { from?: string; to?: string }, since?: string) => {
    const books = B();
    const { address, network } = w;
    const settled = new Date(Date.now() - SETTLE).toISOString();
    const h = await evmHistory(f, network, address, key, { ...opts, from: since ? since.slice(0, 10) : range.from, to: range.to, trusted: trustedKeys(books.trustedTokens) });
    // Reading can take a minute: a restore, a clear or an edit of the wallet may have happened meanwhile.
    if (B() !== books || !books.wallets.includes(w) || w.address !== address || w.network !== network)
      throw new HttpError(409, "The wallet or the books changed while reading, so nothing was added. Try again.");
    const inTime = (x: { date: string }) => !since || (x.date >= since && x.date <= settled);
    const transactions = h.transactions.filter(inTime);
    const spamLegs = h.spam.filter(inTime);
    const base = historyBase(w);
    const spam = keepSpam(w, spamLegs);
    // Skip what is already in this wallet's books (same transaction hash), so it can be run again.
    const have = new Set(B().transactions.filter((t) => t.wallet === w.name && t.txHash).map((t) => t.txHash!.toLowerCase()));
    const fresh = transactions.filter((t) => !have.has(t.txHash.toLowerCase()));
    const batch = newId();
    const now = new Date().toISOString();
    // Remember the token contracts seen, so Balance check reads those tokens too.
    const known = new Set(B().tokenContracts.map((c) => `${c.network}|${c.address.toLowerCase()}`));
    for (const c of h.contracts) if (!known.has(`${w.network}|${c.address}`)) B().tokenContracts.push({ network: w.network, ...c });
    for (const t of fresh) B().transactions.push({ ...t, wallet: w.name, id: newId(), source: "chain", batch, createdAt: now, updatedAt: now });
    if (fresh.length) store.audit("import", "transaction", `${since ? "Automatically fetched" : "Imported"} ${fresh.length} transactions for ${w.name} from ${w.network} (Etherscan)`);
    // Everything up to `settled` is now read, unless the import stopped early or left a gap after the last read.
    const toNow = !range.to || range.to >= ymd(new Date());
    const noGap = !base || !range.from || range.from <= base.slice(0, 10);
    const read = B().historyRead;
    if (!h.truncated && toNow && noGap) read[w.id] = base && base > settled ? base : settled;
    // Keep the old point, so a gap is still filled the next time.
    else if (base) read[w.id] = base;
    // A first import that ends on a chosen past day: later days were left out on purpose, so don't add them.
    else if (!toNow) read[w.id] = null;
    const days = fresh.map((t) => t.date).sort();
    return {
      imported: fresh.length, alreadyThere: transactions.length - fresh.length, read: h.read, truncated: h.truncated, skippedTokens: h.skippedTokens,
      zeroValue: h.zeroValue, spam: spamLegs.length, spamNew: spam.added, spamRemoved: spam.removed, from: days[0] ?? null, to: days.at(-1) ?? null,
    };
  };
  app.post<{ Params: { id: string } }>("/api/wallets/:id/history", async (req) => {
    const w = B().wallets.find((x) => x.id === req.params.id);
    if (!w) throw new HttpError(404, "Connection not found");
    if (!(w.network in EVM_RPC)) throw new HttpError(400, `Importing history works for EVM networks (${Object.keys(EVM_RPC).join(", ")})`);
    const ok = readable(w.network, w.address);
    if (!ok.ok) throw new HttpError(400, ok.why);
    const key = keys.get("etherscan");
    if (!key) throw new HttpError(400, "Add your free Etherscan API key first (Settings → API keys)");
    const body = HistoryRange.parse(req.body ?? {});
    if (body.from && body.to && body.from > body.to) throw new HttpError(400, "The From date is after the To date");
    return done(await importHistory(w, key, { from: body.from || undefined, to: body.to || undefined }));
  });

  /**
   * Fetches new transactions for every EVM wallet whose history was imported once before. The app
   * calls this each time it is opened. The first import stays with the user, who picks its dates.
   */
  const fetchNew = async () => {
    const results: { wallet: string; imported: number; spam: number; error?: string }[] = [];
    const key = keys.get("etherscan");
    if (B().settings.autoFetch === false || !key) return { results };
    for (const w of [...B().wallets]) {
      if (!(w.network in EVM_RPC) || !readable(w.network, w.address).ok) continue;
      const since = historyBase(w);
      // Read moments ago (e.g. the page was reloaded): nothing to ask for.
      if (!since || Date.parse(since) > Date.now() - SETTLE - RECHECK) continue;
      try {
        const r = await importHistory(w, key, {}, since);
        store.save();
        results.push({ wallet: w.name, imported: r.imported, spam: r.spamNew });
      } catch (e) {
        // A wallet deleted or edited meanwhile is simply left for the next time.
        if (!(e instanceof HttpError)) results.push({ wallet: w.name, imported: 0, spam: 0, error: (e as Error).message });
      }
    }
    return { results };
  };
  let fetching: ReturnType<typeof fetchNew> | null = null;
  // Two open tabs share one run.
  app.post("/api/wallets/fetch-new", async () => (fetching ??= fetchNew().finally(() => (fetching = null))));

  // ---------------- Fake and spam tokens ----------------
  /**
   * Saves spam transfers found by an import for review, and takes out of the books any that an
   * earlier import (before this check existed) had already booked, matched by transaction hash,
   * direction, token and amount. Their token contracts are dropped from Balance check too.
   */
  const keepSpam = (w: Wallet, legs: SpamLeg[]) => {
    const b = B();
    const now = new Date().toISOString();
    const key = (x: { wallet: string; txHash: string; contract: string; direction: string; amount: string }) => [x.wallet, x.txHash, x.contract, x.direction, x.amount].join("|");
    const have = new Set(b.spam.map(key));
    let added = 0;
    let removed = 0;
    for (const l of legs) {
      const rec = { id: newId(), wallet: w.name, network: w.network, foundAt: now, ...l };
      if (!have.has(key(rec))) {
        have.add(key(rec));
        b.spam.push(rec);
        added++;
      }
      const side = l.direction === "in" ? "received" : "sent";
      const t = b.transactions.find((x) => {
        const h = x.txHash?.toLowerCase();
        const leg = x[side];
        return x.wallet === w.name && x.source === "chain" && h && (h === l.txHash || h.startsWith(`${l.txHash}:`)) && leg?.asset === l.asset && leg.amount === l.amount;
      });
      if (!t) continue;
      delete t[side];
      if (!t.sent && !t.received && !t.fee) b.transactions = b.transactions.filter((x) => x !== t);
      else t.updatedAt = now;
      removed++;
    }
    const bad = new Set(legs.map((l) => l.contract).filter(Boolean));
    b.tokenContracts = b.tokenContracts.filter((c) => !(c.network === w.network && bad.has(c.address.toLowerCase())));
    if (added) store.audit("import", "spam token", `Set aside ${added} fake or spam token transfers for ${w.name} (not booked)`);
    if (removed) store.audit("delete", "transaction", `Took ${removed} fake or spam token transfers out of ${w.name}'s books`);
    return { added, removed };
  };

  app.get("/api/spam", async () => ({
    rows: [...B().spam].sort((a, b) => b.date.localeCompare(a.date)),
    trusted: B().trustedTokens,
  }));

  /** "Not spam": trusts the token's contract and books every transfer of it that was set aside. */
  app.post<{ Params: { id: string } }>("/api/spam/:id/trust", async (req) => {
    const b = B();
    const s = b.spam.find((x) => x.id === req.params.id);
    if (!s) throw new HttpError(404, "Spam transfer not found");
    if (!/^0x[0-9a-f]{40}$/.test(s.contract)) throw new HttpError(400, "This token's contract is unknown, so it can't be trusted");
    if (!b.wallets.some((x) => x.name === s.wallet)) throw new HttpError(400, `Unknown wallet "${s.wallet}"`);
    if (!b.trustedTokens.some((x) => x.network === s.network && x.address.toLowerCase() === s.contract))
      b.trustedTokens.push({ network: s.network, address: s.contract, symbol: s.asset });
    if (!b.tokenContracts.some((x) => x.network === s.network && x.address.toLowerCase() === s.contract))
      b.tokenContracts.push({ network: s.network, symbol: s.asset, address: s.contract });
    const moving = b.spam.filter((x) => x.network === s.network && x.contract === s.contract && b.wallets.some((w) => w.name === x.wallet));
    const now = new Date().toISOString();
    const batch = newId();
    for (const x of moving) {
      const hashes = new Set(b.transactions.filter((t) => t.wallet === x.wallet && t.txHash).map((t) => t.txHash!.toLowerCase()));
      let hash = x.txHash;
      for (let n = 2; hashes.has(hash); n++) hash = `${x.txHash}:${n}`;
      b.transactions.push({
        id: newId(), date: x.date, wallet: x.wallet, txHash: hash, description: `On-chain token transfer (${x.asset}, marked not spam)`,
        ...(x.direction === "in" ? { received: { asset: x.asset, amount: x.amount } } : { sent: { asset: x.asset, amount: x.amount } }),
        source: "chain", batch, createdAt: now, updatedAt: now,
      });
    }
    const ids = new Set(moving.map((x) => x.id));
    b.spam = b.spam.filter((x) => !ids.has(x.id));
    store.audit("update", "spam token", `Marked ${s.asset} (${s.contract}) on ${s.network} as not spam; booked ${moving.length} transfers`);
    return done({ booked: moving.length });
  });

  // ---------------- DeFi Positions ----------------
  const DefiRow = z.object({
    wallet: z.string().trim().max(80).default(""),
    protocol: z.string().trim().min(1, "Protocol is required").max(80),
    market: z.string().trim().max(120).default(""),
    kind: z.enum(DEFI_KINDS, { message: `Kind must be one of ${DEFI_KINDS.join(", ")}` }),
    asset: z.string().trim().max(20).transform((x) => x.toUpperCase()),
    quantity: z.string().trim().regex(/^\d+(\.\d+)?$/, "Quantity must be a positive number"),
    asof: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "As Of must be YYYY-MM-DD"),
    source: z.string().trim().max(200).default(""),
    evidence: z.string().trim().max(500).default(""),
  });
  app.get("/api/defi/template.csv", async (_req, reply) =>
    reply.type("text/csv").header("content-disposition", 'attachment; filename="defi-positions-template.csv"').send(
      toCsv(["Wallet", "Protocol", "Market", "Kind", "Asset", "Quantity", "As Of", "Source", "Evidence"], [
        ["Ledger", "Aave V3", "Ethereum main market", "supplied", "ETH", "2.5", "2024-12-31", "app.aave.com", "screenshot 2024-12-31"],
        ["Ledger", "Aave V3", "Ethereum main market", "borrowed", "USDC", "1500", "2024-12-31", "app.aave.com", ""],
        ["Ledger", "Lido", "stETH", "none", "", "0", "2024-12-31", "checked", "nothing held"],
      ]),
    ),
  );
  app.post("/api/defi/import", async (req, reply) => {
    const { file } = z.object({ file: z.string().max(200).default("upload.csv") }).parse(req.query);
    if (typeof req.body !== "string") return reply.status(415).send({ error: "Send the CSV as text/csv" });
    const issues: { row: number; message: string }[] = [];
    const lines: Omit<DefiLine, "id" | "batch">[] = [];
    parseCsvRecords(req.body).forEach((r, i) => {
      const res = DefiRow.safeParse(r);
      if (!res.success) return void issues.push({ row: i + 2, message: res.error.issues.map((x) => x.message).join("; ") });
      const v = res.data;
      if (v.kind !== "none" && (!v.asset || new Decimal(v.quantity).isZero())) return void issues.push({ row: i + 2, message: "Asset and a quantity above 0 are required (use kind 'none' for checked, nothing held)" });
      if (v.wallet && !B().wallets.some((w) => w.name === v.wallet)) return void issues.push({ row: i + 2, message: `Unknown wallet "${v.wallet}"` });
      lines.push({ wallet: v.wallet, protocol: v.protocol, market: v.market, kind: v.kind, asset: v.asset, quantity: v.quantity, asOf: v.asof, source: v.source, evidence: v.evidence });
    });
    if (!lines.length && !issues.length) issues.push({ row: 1, message: "The file has no rows" });
    // All or nothing.
    if (issues.length) return { imported: 0, issues };
    const batch = newId();
    for (const l of lines) B().defi.push({ ...l, id: newId(), batch });
    const dates = [...new Set(lines.map((l) => l.asOf))].sort();
    B().defiImports.push({ batch, at: new Date().toISOString(), file, lines: lines.length, dates });
    store.audit("import", "defi", `Imported ${lines.length} DeFi position lines from ${file}`);
    return done({ imported: lines.length, issues: [] });
  });
  app.delete<{ Params: { batch: string } }>("/api/defi/imports/:batch", async (req) => {
    const imp = B().defiImports.find((x) => x.batch === req.params.batch);
    if (!imp) throw new HttpError(404, "Import not found");
    B().defi = B().defi.filter((l) => l.batch !== imp.batch);
    B().defiImports = B().defiImports.filter((x) => x.batch !== imp.batch);
    store.audit("delete", "defi", `Removed DeFi import ${imp.file} (${imp.lines} lines)`);
    return done({ deleted: true });
  });
  app.get("/api/defi", async (req) => {
    const { asOf } = z.object({ asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
    return defiView(B(), asOf);
  });

  // ---------------- Integrations (previews only) ----------------
  app.get("/api/integrations", async () => integrationsPreview(B()));
}

const ASSET_KINDS = new Set(["supplied", "collateral", "lp", "staked"]);
function defiView(b: Books, asOfDay?: string) {
  const asOf = asOfDay ?? b.defi.reduce((m, l) => (l.asOf > m ? l.asOf : m), "");
  // The latest snapshot per wallet + protocol at or before the date.
  const latest = new Map<string, string>();
  for (const l of b.defi) {
    if (asOf && l.asOf > asOf) continue;
    const k = `${l.wallet}\u0000${l.protocol}`;
    if (!latest.has(k) || l.asOf > latest.get(k)!) latest.set(k, l.asOf);
  }
  const lines = b.defi.filter((l) => latest.get(`${l.wallet}\u0000${l.protocol}`) === l.asOf && l.kind !== "none");
  const prices = asOf ? latestPrices(b, new Date(`${asOf}T23:59:59Z`)) : new Map();
  const priceOf = (a: string) => (a === b.settings.baseCurrency ? { price: new Decimal(1), date: asOf } : prices.get(a));
  const valued = lines.map((l) => {
    const p = priceOf(l.asset);
    const v = p ? p.price.mul(l.quantity) : null;
    return { ...l, price: p?.price.toString() ?? null, priceDate: p?.date ?? null, value: v?.toString() ?? null };
  });
  const total = (pred: (k: string) => boolean) => sum(valued.filter((l) => pred(l.kind) && l.value).map((l) => new Decimal(l.value!)));
  const assets = total((k) => ASSET_KINDS.has(k));
  const borrowed = total((k) => k === "borrowed");
  const protocols = [...new Set(valued.map((l) => l.protocol))].sort().map((p) => {
    const ls = valued.filter((l) => l.protocol === p);
    const net = sum(ls.filter((l) => l.value && l.kind !== "reward").map((l) => new Decimal(l.value!).mul(l.kind === "borrowed" ? -1 : 1)));
    return { protocol: p, net: net.toString(), lines: ls };
  });

  // Tie-out per asset: wallet balance read from the network + net in DeFi, against the books.
  const tie = [...new Set(valued.filter((l) => l.kind !== "reward").map((l) => l.asset))].sort().map((asset) => {
    const inDefi = sum(valued.filter((l) => l.asset === asset && ASSET_KINDS.has(l.kind)).map((l) => new Decimal(l.quantity)))
      .minus(sum(valued.filter((l) => l.asset === asset && l.kind === "borrowed").map((l) => new Decimal(l.quantity))));
    const read = b.walletBalances.filter((x) => x.asset === asset);
    const wallet = read.length ? sum(read.map((x) => new Decimal(x.quantity))) : null;
    const books = asOf ? bookQuantityAt(b, asset, "", `${asOf}T23:59:59.999Z`) : ZERO;
    const totalHold = wallet ? wallet.plus(inDefi) : null;
    return { asset, wallet: wallet?.toString() ?? null, inDefi: inDefi.toString(), total: totalHold?.toString() ?? null, books: books.toString(), difference: totalHold ? totalHold.minus(books).toString() : null };
  });

  return {
    asOf: asOf || null,
    recordedLines: b.defi.length,
    tiles: {
      assets: assets.toString(),
      borrowed: borrowed.toString(),
      net: assets.minus(borrowed).toString(),
      rewards: total((k) => k === "reward").toString(),
      protocols: protocols.length,
    },
    unpriced: [...new Set(valued.filter((l) => !l.value).map((l) => l.asset))],
    protocols,
    tie,
    imports: [...b.defiImports].reverse(),
  };
}

function integrationsPreview(b: Books) {
  const c = compute(b);
  const first = c.result.journal.slice(0, 5);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const acct = (a: string) => a.split(":")[0]!;
  const quickbooks = first.map((e) => ({
    TxnDate: day(e.date),
    DocNumber: e.id.slice(3, 24),
    PrivateNote: e.description,
    Line: e.lines.filter((l) => !l.debit.isZero() || !l.credit.isZero()).map((l) => ({
      Description: l.memo ?? e.description,
      Amount: Number((l.debit.isZero() ? l.credit : l.debit).toFixed(2)),
      DetailType: "JournalEntryLineDetail",
      JournalEntryLineDetail: { PostingType: l.debit.isZero() ? "Credit" : "Debit", AccountRef: { name: acct(l.account) } },
    })),
  }));
  const netsuite = first.map((e) => ({
    recordType: "journalentry",
    trandate: day(e.date),
    memo: e.description,
    externalId: e.id,
    line: e.lines.filter((l) => !l.debit.isZero() || !l.credit.isZero()).map((l) => ({
      account: acct(l.account),
      debit: l.debit.isZero() ? undefined : Number(l.debit.toFixed(2)),
      credit: l.credit.isZero() ? undefined : Number(l.credit.toFixed(2)),
      memo: [l.memo, l.asset && l.quantity ? `${l.quantity} ${l.asset}` : null].filter(Boolean).join(" · ") || undefined,
    })),
  }));
  const api = [
    ["GET", "/api/state", "Settings, wallets, contacts, accounts and the Left to close counts"],
    ["GET", "/api/dashboard", "Dashboard tiles, holdings, distribution, tax summary"],
    ["GET", "/api/balance-check", "Balance check for every wallet: blockchain against software, per token (last reading)"],
    ["GET/POST/PUT/DELETE", "/api/wallets", "Wallet and bank connections"],
    ["GET/POST/PUT", "/api/transactions", "Transactions (with type, running balance, price, value)"],
    ["POST", "/api/transactions/import", "Import the transaction CSV template (text/csv)"],
    ["POST", "/api/transactions/bulk", "Categorize, set contact or label, delete selected"],
    ["GET/POST/PUT/DELETE", "/api/contacts, /api/accounts", "Contacts and chart of accounts"],
    ["GET", "/api/reports/{balance|balance-sheet|pnl|trial|journal|categories|raw-data|processed-data}", "Reports; add format=csv to download"],
    ["GET", "/api/tax", "Tax engine (method, year; csv=disposals|lots)"],
    ["GET", "/api/journal", "Journal entries"],
    ["GET/POST", "/api/recon, /api/recon/balances, /api/recon/run", "Reconciliation"],
    ["GET/POST/DELETE", "/api/prices, /api/prices/fetch", "Prices; fetch daily prices (Coinbase, CoinMarketCap or DefiLlama)"],
    ["POST", "/api/wallets/{id}/check, /api/wallets/refresh", "Read balances from the networks"],
    ["POST", "/api/wallets/{id}/history", "Import an EVM wallet's transaction history (Etherscan)"],
    ["POST", "/api/wallets/fetch-new", "Fetch new transactions for every EVM wallet already imported (runs when the app opens)"],
    ["GET/PUT", "/api/keys", "API keys (only whether one is set is shown)"],
    ["GET/POST/DELETE", "/api/defi, /api/defi/import", "DeFi positions"],
    ["GET/POST", "/api/audit, /api/snapshots", "Audit trail and snapshots"],
    ["GET/POST", "/api/backup, /api/restore, /api/clear", "Backup, restore, clear"],
  ].map(([method, path, what]) => ({ method, path, what }));
  const webhooks = [
    { event: "transaction.created", when: "A transaction is added or imported" },
    { event: "transaction.categorized", when: "A category is set or changed" },
    { event: "reconciliation.completed", when: "A reconciliation run finishes" },
    { event: "period.closed", when: "A snapshot marks a month-end close" },
  ];
  return { entries: c.result.journal.length, quickbooks, netsuite, api, webhooks };
}
