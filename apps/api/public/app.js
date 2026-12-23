// Crypto Ledger app: one page per menu item, switched by the address (#dashboard, #wallets, ...).
// All figures come from the server's accounting engine; this file only shows and edits them.
"use strict";

// ---------- Helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const usd = (v) => {
  const n = num(v);
  if (n === null) return "—";
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n !== 0 && Math.abs(n) < 0.01) return (n < 0 ? "−" : "") + "<$0.01";
  return (n < 0 ? "−$" : "$") + s;
};
const qty = (v) => {
  const n = num(v);
  if (n === null) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: 8 });
};
const price = (v) => {
  const n = num(v);
  if (n === null) return "—";
  return "$" + n.toLocaleString("en-US", n < 1 ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const tone = (v) => (num(v) === null ? "" : num(v) < 0 ? "neg" : num(v) > 0 ? "pos" : "");
const day = (iso) => (iso ? iso.slice(0, 10) : "");
const dt = (iso) => (iso ? iso.slice(0, 16).replace("T", " ") : "");
const short = (s, n = 6) => (s && s.length > n * 2 + 3 ? `${s.slice(0, n)}…${s.slice(-4)}` : s || "");
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const TYPE_NAMES = {
  buy: "Buy", sell: "Sell", trade: "Trade", deposit: "Deposit", withdrawal: "Withdrawal", fiat_deposit: "Cash in",
  fiat_withdrawal: "Cash out", income: "Income", transfer: "Transfer", transfer_in: "Transfer in", transfer_out: "Transfer out",
  gift_out: "Gift out", lost: "Lost", cost: "Payment", fee_only: "Fee", unknown: "Unknown",
};
const WALLET_TYPE_NAMES = { hot: "Hot Wallet", cold: "Cold Storage", exchange: "Exchange", bank: "Bank Account", custodian: "Custodian" };

async function api(method, url, body, type = "application/json", quiet = false) {
  const saving = method !== "GET" && !quiet;
  if (saving) setSaved("busy");
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": type },
    body: body === undefined ? undefined : type === "application/json" ? JSON.stringify(body) : body,
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (res.status === 401 && data?.signIn) {
    location.replace("/#signin");
    throw new Error("Please sign in again");
  }
  if (!res.ok) {
    if (saving) setSaved("err");
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  if (saving) setSaved("ok");
  return data;
}
function setSaved(state) {
  const el = $("#saved");
  el.className = "saved" + (state === "busy" ? " busy" : state === "err" ? " err" : "");
  el.innerHTML = `<span class="dot"></span>${state === "busy" ? "Saving…" : state === "err" ? "Not saved" : "Saved"}`;
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4500);
}

// ---------- Modal and menus ----------
function modal(title, bodyHtml, { okText = "Save", onOk, danger = false, cancelText = "Cancel", extra = "", wide = false, full = false } = {}) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-bg${full ? " full" : ""}"><div class="modal${wide ? " wide" : ""}${full ? " full" : ""}" role="dialog" aria-label="${esc(title)}">
    <div class="modal-h"><h3>${esc(title)}</h3><button class="bt bt-g bt-sm" data-x>✕</button></div>
    <form id="mform">${bodyHtml}<div id="merr"></div>
    <div class="modal-f">${extra}<button type="button" class="bt bt-g" data-x>${esc(cancelText)}</button>
    ${onOk ? `<button type="submit" class="bt ${danger ? "bt-danger" : ""}">${esc(okText)}</button>` : ""}</div></form></div></div>`;
  const close = () => (root.innerHTML = "");
  root.querySelectorAll("[data-x]").forEach((b) => (b.onclick = close));
  $(".modal-bg", root).onclick = (e) => {
    if (e.target.classList.contains("modal-bg")) close();
  };
  $("#mform").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const keep = await onOk(new FormData(e.target), e.submitter);
      if (keep !== true) close();
    } catch (err) {
      $("#merr").innerHTML = `<div class="err-box">${esc(err.message)}</div>`;
    }
  };
  const first = root.querySelector("input,select,textarea");
  if (first) first.focus();
  return { close, root };
}
const closeModal = () => ($("#modal-root").innerHTML = "");

function openMenu(anchor, sections) {
  closeMenus();
  const m = document.createElement("div");
  m.className = "menu";
  m.innerHTML = sections
    .map((s) => (s.head ? `<div class="mh">${esc(s.head)}</div>` : "") + s.items.map((it, i) => `<button data-i="${s.head}|${i}">${esc(it[0])}</button>`).join(""))
    .join("");
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + window.scrollY + 4}px`;
  m.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.innerWidth - m.offsetWidth - 12))}px`;
  if (r.bottom + m.offsetHeight > window.innerHeight) m.style.top = `${r.top + window.scrollY - m.offsetHeight - 4}px`;
  m.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const [head, i] = b.dataset.i.split("|");
    const sec = sections.find((s) => String(s.head) === head);
    closeMenus();
    sec.items[Number(i)][1]();
  };
  setTimeout(() => document.addEventListener("click", closeMenus, { once: true }), 0);
}
function closeMenus() {
  document.querySelectorAll(".menu").forEach((m) => m.remove());
}

function pickFile(accept = ".csv,text/csv") {
  return new Promise((resolve) => {
    const i = document.createElement("input");
    i.type = "file";
    i.accept = accept;
    i.onchange = () => resolve(i.files[0] || null);
    i.click();
  });
}

// ---------- App state and routing ----------
const S = { state: null, view: "dashboard", tx: { rows: [], tab: "all", search: "", asset: "", wallet: "", selected: new Set() }, dash: { by: "asset" } };
const VIEWS = {
  dashboard: ["Dashboard", renderDashboard],
  wallets: ["Wallet/Bank Connection", renderWallets],
  transactions: ["Transactions", renderTransactions],
  contacts: ["Contacts", renderContacts],
  categories: ["Categories", renderCategories],
  reports: ["Reports", renderReports],
  tax: ["Tax Engine", renderTax],
  journal: ["Journal Entries", renderJournal],
  reconciliation: ["Reconciliation", renderReconciliation],
  prices: ["Prices", renderPrices],
  defi: ["DeFi Positions", renderDefi],
  audit: ["Audit Trail", renderAudit],
  integrations: ["Integrations", renderIntegrations],
  database: ["Database", renderDatabase],
  settings: ["Settings", renderSettings],
  help: ["Help", renderHelp],
};

async function loadState() {
  S.state = await api("GET", "/api/state");
  const s = S.state.settings;
  $("#tb-meta").textContent = `${s.method} · ${s.jurisdiction} · ${s.baseCurrency}`;
  renderCloseStrip(S.state.leftToClose);
}

function reconChip(r) {
  const [color, text] =
    r.state === "not_run" ? ["var(--muted)", "Reconciliation not run"]
    : r.state === "stale" ? ["var(--yel)", "Reconciliation out of date"]
    : r.open ? ["var(--red)", `<b>${r.open}</b> of ${r.total} balances not matched`]
    : ["var(--grn)", `All ${r.total} balances matched`];
  return `<button class="cs-i" data-go="reconciliation"><span class="cs-d" style="background:${color}"></span>${text}</button>`;
}
function renderCloseStrip(c) {
  const item = (n, text, color, go) =>
    `<button class="cs-i" data-go="${go}"><span class="cs-d" style="background:${color}"></span><b>${n.toLocaleString()}</b> ${text}</button>`;
  $("#close-strip").innerHTML =
    `<span class="lbl">Left to close</span>` +
    item(c.priceNeeded, "price needed", c.priceNeeded ? "var(--yel)" : "var(--grn)", "transactions:price") +
    item(c.toCategorise, "to categorise", c.toCategorise ? "var(--yel)" : "var(--grn)", "transactions:uncat") +
    item(c.toReview, "to review", c.toReview ? "var(--red)" : "var(--grn)", "transactions:review") +
    reconChip(c.reconciliation);
  $("#close-strip").querySelectorAll("[data-go]").forEach(
    (b) =>
      (b.onclick = () => {
        const [v, tab] = b.dataset.go.split(":");
        if (tab) S.tx.tab = tab;
        go(v);
      }),
  );
}

function go(view) {
  if (location.hash.slice(1) === view) route();
  else location.hash = view;
}

async function route() {
  const view = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : "dashboard";
  S.view = view;
  document.querySelectorAll(".sb-item").forEach((a) => a.classList.toggle("act", a.dataset.view === view));
  $("#tb-title").textContent = VIEWS[view][0];
  $("#tb-center").innerHTML = "";
  closeDrawer();
  $("#bulk-bar").hidden = true;
  closeMenus();
  closeModal();
  const ct = $("#content");
  try {
    await loadState();
    await VIEWS[view][1](ct);
  } catch (e) {
    ct.innerHTML = `<div class="card"><h3>Something went wrong</h3><div class="err-box">${esc(e.message)}</div><p class="tm">Check that the app is still running (pnpm api), then reload the page.</p></div>`;
  }
}
async function refresh() {
  await route();
}

// ---------- Dashboard ----------
async function renderDashboard(ct) {
  const [d, df, bc] = await Promise.all([api("GET", "/api/dashboard"), api("GET", "/api/defi"), api("GET", "/api/balance-check")]);
  const t = d.tiles;
  if (!t.transactions && !S.state.wallets.length) {
    ct.innerHTML = `<div class="card empty"><h3>Your books are empty</h3>
      <p>Add a wallet or bank connection, import a transactions CSV, or load the sample data to look around.</p>
      <button class="bt" id="e-w">+ Add Connection</button><button class="bt bt-g" id="e-i">⬆ Import transactions CSV</button><button class="bt bt-g" id="e-s">Load sample data</button></div>`;
    $("#e-w").onclick = () => showWalletForm();
    $("#e-i").onclick = importTransactionsCsv;
    $("#e-s").onclick = loadSample;
    return;
  }
  const tile = (l, v, s, cls = "") => `<div class="tile"><div class="st-l">${l}</div><div class="st-v ${cls}">${v}</div><div class="st-s">${s}</div></div>`;
  const unpriced = t.unpricedAssets.length ? ` · ${t.unpricedAssets.length} not priced` : "";
  const maxTx = Math.max(1, ...d.distribution.map((x) => x.transactions));
  const byAsset = d.holdingsByAsset.length
    ? `<table><thead><tr><th>Asset</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Value</th><th class="r">P&L</th><th class="r">%</th></tr></thead><tbody>
      ${d.holdingsByAsset.map((h) => `<tr><td><b>${esc(h.asset)}</b></td><td class="r">${qty(h.amount)}</td>
        <td class="r">${h.price ? `${price(h.price)}<div class="tm" style="font-size:11px">${esc(h.priceDate)}</div>` : `<span class="warn">not priced</span>`}</td>
        <td class="r">${usd(h.value)}</td><td class="r ${tone(h.unrealized)}">${usd(h.unrealized)}</td><td class="r">${h.share ? h.share + "%" : "—"}</td></tr>`).join("")}
      </tbody></table>`
    : `<div class="empty">No holdings yet.</div>`;
  const byWallet = d.holdingsByWallet.length
    ? `<table><thead><tr><th>Wallet</th><th>Asset</th><th class="r">Qty</th><th class="r">Value</th><th class="r">P&L</th></tr></thead><tbody>
      ${d.holdingsByWallet.flatMap((w) => w.holdings.map((h, i) => `<tr><td>${i ? "" : `<b>${esc(w.wallet)}</b>`}</td><td>${esc(h.asset)}</td><td class="r">${qty(h.amount)}</td><td class="r">${usd(h.value)}</td><td class="r ${tone(h.unrealized)}">${usd(h.unrealized)}</td></tr>`)).join("")}
      </tbody></table>`
    : `<div class="empty">No holdings yet.</div>`;
  const tx = d.taxSummary;
  ct.innerHTML = `
    <div class="tiles">
      ${tile("Total Portfolio", usd(t.totalPortfolio), `<span class="${tone(t.unrealized)}">${num(t.unrealized) >= 0 ? "▲" : "▼"} ${usd(t.unrealized)} unrealized</span>${esc(unpriced)}`)}
      ${df.recordedLines ? tile("DeFi (net)", usd(df.tiles.net), `${plural(df.tiles.protocols, "protocol")} · as of ${esc(df.asOf)}${df.unpriced.length ? ` · ${df.unpriced.length} not priced` : ""}`) : tile("DeFi (net)", "—", "No DeFi positions imported")}
      ${tile("Realized P&L · all time", usd(t.realized), `${plural(t.disposals, "disposal")} (${esc(S.state.settings.method)})`, tone(t.realized))}
      ${tile("Transactions", t.transactions.toLocaleString(), plural(t.connections, "connection"))}
      ${tile("Total Fees", usd(t.totalFees), "All time")}
      ${bcTile(bc, tile)}
    </div>
    <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr);align-items:start">
      <div class="card"><div class="card-h"><div><h3>Holdings by Asset</h3><div class="sub">Current positions at market (latest recorded price)</div></div>
        <div><button class="bt bt-g bt-sm ${S.dash.by === "asset" ? "on" : ""}" data-by="asset">By asset</button>
        <button class="bt bt-g bt-sm ${S.dash.by === "wallet" ? "on" : ""}" data-by="wallet">By wallet & token</button></div></div>
        <div class="tw">${S.dash.by === "asset" ? byAsset : byWallet}</div></div>
      <div>
        <div class="card"><h3>Connection Distribution</h3><div class="sub">Transactions per wallet or bank</div>
          ${d.distribution.length ? d.distribution.map((w) => `<div style="margin:8px 0"><div style="display:flex;justify-content:space-between"><span>${esc(w.wallet)}</span><span class="tm">${plural(w.transactions, "txn")}</span></div>
            <div class="bar"><i style="width:${(w.transactions / maxTx) * 100}%;background:${esc(w.color)}"></i></div></div>`).join("") : `<div class="tm">No connections yet.</div>`}
        </div>
        <div class="card"><h3>Tax Summary (${tx.year})</h3>
          <div class="status-list">
            <div><span>Short-term gains</span><span class="pos">${usd(tx.shortTermGains)}</span></div>
            <div><span>Short-term losses</span><span class="neg">${usd(tx.shortTermLosses)}</span></div>
            <div><span>Long-term gains</span><span class="pos">${usd(tx.longTermGains)}</span></div>
            <div><span>Long-term losses</span><span class="neg">${usd(tx.longTermLosses)}</span></div>
            <div><b>Net P&L</b><b class="${tone(tx.net)}">${usd(tx.net)}</b></div>
          </div></div>
        <div class="card"><h3>System Status</h3>
          <div class="status-list">
            <div><span>Audit Log</span><span class="tm">${plural(d.status.auditEntries, "entry").replace("entrys", "entries")}</span></div>
            <div><span>Prices</span><span class="tm">${plural(d.status.recordedPrices, "recorded price")}</span></div>
            <div><span>Tax Engine</span><span class="tm">${esc(d.status.method)}</span></div>
            <div><span>Engine warnings</span><span class="${d.status.warnings ? "warn" : "tm"}">${d.status.warnings}</span></div>
            <div><span>Reconciliation</span><span class="tm">${esc(d.status.reconciliation)}</span></div>
            <div><span>Snapshots</span><span class="tm">${d.status.snapshots} taken</span></div>
          </div></div>
        ${bcCard(bc)}
      </div>
    </div>`;
  ct.querySelectorAll("[data-by]").forEach((b) => (b.onclick = () => ((S.dash.by = b.dataset.by), renderDashboard(ct))));
  const card = $("#d-bc");
  if (card) {
    card.onclick = () => showAllBalanceChecks(bc);
    card.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), showAllBalanceChecks(bc));
  }
}

// Dashboard: Balance check for every wallet (blockchain against software, from the last reading).
function bcTile(bc, tile) {
  const n = bc.totals;
  if (!n.checked) return tile("Balance check", "—", n.checkable ? "Not checked yet" : "No wallet address to check");
  if (n.different) return tile("Balance check", `${n.different} ✗`, `${plural(n.different, "token")} ${n.different === 1 ? "doesn't" : "don't"} match the blockchain`, "neg");
  return tile("Balance check", "✓ Match", `${plural(n.matched, "token")} in ${plural(n.checked, "wallet")} match`, "pos");
}
// Small card under System Status: one line per wallet. Clicking it opens the full table.
function bcCard(bc) {
  if (!bc.wallets.length) return "";
  const n = bc.totals;
  const status = (w) => !w.readable.ok ? `<span class="tm">No address to read</span>`
    : !w.readAt ? `<span class="tm">Not checked yet</span>`
    : w.summary.different ? `<span class="neg">${plural(w.summary.different, "token")} ${w.summary.different === 1 ? "differs" : "differ"}</span>`
    : `<span class="pos">✓ All match</span>`;
  const total = !n.checked ? `<span class="tm">Not checked yet</span>`
    : n.different ? `<b class="neg">${plural(n.different, "token")} ${n.different === 1 ? "differs" : "differ"}</b>` : `<b class="pos">✓ All match</b>`;
  return `<div class="card bc-card" id="d-bc" role="button" tabindex="0" title="Open the full Balance check"><h3>Balance Check</h3>
    <div class="status-list">
      ${bc.wallets.map((w) => `<div><span>${esc(w.name)}</span>${status(w)}</div>`).join("")}
      <div><b>Overall</b>${total}</div>
    </div>
    <div class="bc-open">Open full check →</div></div>`;
}
// The full Balance check for every wallet, in a window.
function showAllBalanceChecks(bc) {
  const n = bc.totals;
  const extra = n.checkable ? `<button type="button" class="bt bt-g" id="d-bc-all">⟳ Check all wallets</button>` : `<button type="button" class="bt bt-g" id="d-bc-w">Add a wallet address</button>`;
  const m = modal("Balance check: all wallets", bcFullTable(bc), { cancelText: "Close", extra, full: true });
  m.root.querySelectorAll("[data-dchk]").forEach((b) => (b.onclick = () => balanceCheck(S.state.wallets.find((w) => w.id === b.dataset.dchk), b)));
  const all = m.root.querySelector("#d-bc-all");
  if (all) all.onclick = async () => {
    all.disabled = true;
    all.textContent = "Reading…";
    try {
      const r = await api("POST", "/api/wallets/refresh");
      await refresh();
      showAllBalanceChecks(await api("GET", "/api/balance-check"));
      const failed = r.results.filter((x) => x.error);
      toast(failed.length ? `Could not read ${failed.map((x) => x.wallet).join(", ")}: ${failed[0].error}` : `Read ${plural(r.results.filter((x) => x.ok).length, "wallet")} from the networks`);
    } catch (e) {
      toast(e.message);
      all.disabled = false;
      all.textContent = "⟳ Check all wallets";
    }
  };
  const goW = m.root.querySelector("#d-bc-w");
  if (goW) goW.onclick = () => (closeModal(), go("wallets"));
}
function bcFullTable(bc) {
  const n = bc.totals;
  const verdict = !n.checked
    ? `<span class="tm">No wallet has been checked yet.</span>`
    : n.different
      ? `<span class="neg"><b>${plural(n.different, "token")} ${n.different === 1 ? "doesn't" : "don't"} match.</b></span> <span class="tm">The blockchain is the real balance; the software is missing transactions there.</span>`
      : `<span class="pos"><b>✓ The software matches the blockchain</b></span> <span class="tm">for every token that could be read.</span>`;
  const rows = bc.wallets.map((w) => {
    const s = w.summary;
    const btn = w.readable.ok ? `<button class="bt bt-g bt-sm" data-dchk="${esc(w.id)}" title="Read the blockchain again and show the details">${w.readAt ? "Details" : "Check"}</button>` : "";
    const status = !w.readable.ok ? `<span class="tm">${esc(w.readable.why)}</span>`
      : !w.readAt ? `<span class="chip">Not checked yet</span>`
      : s.different ? `<span class="chip red">${plural(s.different, "token")} ${s.different === 1 ? "differs" : "differ"}</span>`
      : `<span class="chip grn">✓ All match</span>`;
    const head = `<tr class="bc-w"><td><b>${esc(w.name)}</b><div class="tm" style="font-size:11px">${esc(w.network)}${w.readAt ? ` · read ${esc(dt(w.readAt))} UTC` : ""}</div></td><td colspan="4">${status}</td><td class="r">${btn}</td></tr>`;
    // Tokens that don't match first, then tokens held; matching tokens at zero are only counted.
    const shown = w.tokens.filter((t) => t.verdict !== "MATCHED" || num(t.blockchain) !== 0)
      .sort((a, b) => (a.verdict === "MATCHED") - (b.verdict === "MATCHED") || a.asset.localeCompare(b.asset));
    const hidden = w.tokens.length - shown.length;
    const lines = shown.map((t) => `<tr><td style="padding-left:22px">${esc(t.asset)}</td><td class="r">${qty(t.blockchain)}</td><td class="r">${qty(t.software)}</td>
      <td class="r ${t.difference !== null && num(t.difference) ? "neg" : "tm"}">${t.difference === null ? "—" : (num(t.difference) > 0 ? "+" : "") + qty(t.difference)}</td>
      <td><span class="chip ${VERDICT[t.verdict][0]}">${VERDICT[t.verdict][1]}</span></td><td></td></tr>`).join("");
    const more = hidden ? `<tr><td colspan="6" class="tm" style="padding-left:22px;font-size:12px">+ ${plural(hidden, "more token")} at zero, matching</td></tr>` : "";
    return head + lines + more;
  }).join("");
  return `<p class="tm" style="margin-top:0">Blockchain (API) balance against the software's balance, per wallet and token.</p>
    <p style="margin:0 0 10px">${verdict}</p>
    <div class="tw"><table><thead><tr><th>Wallet / token</th><th class="r">Blockchain (API)</th><th class="r">Software (books)</th><th class="r">Difference</th><th>Result</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="tm" style="font-size:12px;margin-bottom:0">Difference = software − blockchain. Differences up to ${esc(bc.tolerance)} count as a match (Settings). "Details" reads the blockchain again and explains where to look.</p>`;
}

// ---------- Wallet/Bank Connection ----------
async function renderWallets(ct) {
  const ws = S.state.wallets;
  const counts = {};
  const span = {};
  const [tx, bal] = await Promise.all([api("GET", "/api/transactions"), api("GET", "/api/wallets/balances")]);
  for (const r of tx.rows) {
    counts[r.wallet] = (counts[r.wallet] || 0) + 1;
    const s = (span[r.wallet] ||= { from: r.date, to: r.date });
    if (r.date < s.from) s.from = r.date;
    if (r.date > s.to) s.to = r.date;
  }
  S.wspan = span;
  const dates = (w) => {
    const s = span[w.name];
    if (!s) return `<div class="wdates tm">No transactions yet, so no dates.</div>`;
    return `<div class="wdates" title="Earliest and latest transaction date in your books for this wallet (UTC)"><span class="tm">Transactions from</span> <b>${esc(fmtDay(s.from))}</b> <span class="tm">to</span> <b>${esc(fmtDay(s.to))}</b></div>`;
  };
  const onChain = (w) => {
    const rows = bal.rows.filter((r) => r.wallet === w.name);
    const ok = bal.readable[w.id];
    const evm = bal.evmNetworks.includes(w.network);
    const why = !w.address && /^0x[0-9a-fA-F]{64}$/.test(w.name.trim())
      ? "The name is a transaction hash (0x + 64 characters), not a wallet address (0x + 40 characters). Press Edit and paste the wallet's address."
      : ok.why;
    if (!ok.ok && evm) return `<div class="warn" style="font-size:12px;margin-top:6px">${esc(why)} Then Balance check and Import history appear here.</div>`;
    if (!rows.length || !rows[0].at) return `<div class="tm" style="font-size:12px;margin-top:6px">${ok.ok ? "Balance not read yet." : esc(ok.why)}</div>`;
    return `<div style="margin-top:6px;font-size:12px"><div class="tm">Blockchain balance, read ${esc(dt(rows[0].at))} UTC</div>${rows.map((r) => `<div style="display:flex;justify-content:space-between;gap:8px"><span>${esc(r.asset)}</span><span>${r.api === null ? "—" : qty(r.api)} <span class="chip ${r.status === "MATCHED" ? "grn" : r.status === "DIFFERENCE" ? "yel" : ""}">${r.status === "MATCHED" ? "matches software" : r.status === "DIFFERENCE" ? `software ${qty(r.books)}` : "not read"}</span></span></div>`).join("")}</div>`;
  };
  const autoLine = (w) => {
    if (!(w.id in bal.autoFetch)) return "";
    const at = bal.autoFetch[w.id];
    return `<div class="tm" style="font-size:12px;margin:6px 0">${at ? `New transactions are fetched when you open the app. Up to date to ${esc(dt(at))} UTC.` : "Press Import history once with the To date empty. After that, new transactions are fetched when you open the app."}</div>`;
  };
  ct.innerHTML = `<div class="ph"><div><h2>Wallet/Bank Connection Management</h2><div class="sub">${plural(ws.length, "connection")} configured</div></div>
    <div class="acts"><button class="bt bt-g" id="w-sync" title="Read the current balance of every wallet that has an address, from public network APIs">⟳ Refresh balances</button><button class="bt bt-g" id="w-imp">⬆ Import transactions CSV</button><button class="bt" id="w-add">+ Add Connection</button></div></div>
    ${ws.length ? `<div class="wallets">${ws.map((w, i) => `<div class="wcard" style="--c:${esc(w.color)};animation-delay:${i * 0.04}s">
        <div style="display:flex;justify-content:space-between;align-items:center"><span class="wn">${esc(w.name)}</span><span class="chip pink">${esc(WALLET_TYPE_NAMES[w.type] || w.type)}</span></div>
        <div class="kv"><span>Account ID</span><span class="mono">${esc(w.accountId)}</span>
          <span>Address</span><span class="mono" title="${esc(w.address)}">${w.address ? esc(short(w.address)) : "—"}</span>
          <span>Network</span><span>${esc(w.network)}</span>
          <span>Transactions</span><span>${(counts[w.name] || 0).toLocaleString()}</span></div>
        ${onChain(w)}
        ${dates(w)}
        ${autoLine(w)}
        <div class="acts"><button class="bt bt-g bt-sm" data-tx="${esc(w.name)}">View transactions</button>${bal.readable[w.id].ok ? `<button class="bt bt-g bt-sm" data-chk="${esc(w.id)}" title="Compare the blockchain's balance with the software's balance, token by token">Balance check</button>` : ""}${bal.readable[w.id].ok && bal.evmNetworks.includes(w.network) ? `<button class="bt bt-g bt-sm" data-hist="${esc(w.id)}" title="Bring in this wallet's transactions from the blockchain">Import history</button>` : ""}<button class="bt bt-g bt-sm" data-edit="${esc(w.id)}">Edit</button><button class="bt bt-g bt-sm" data-del="${esc(w.id)}">Delete</button></div>
      </div>`).join("")}</div>`
      : `<div class="card empty"><h3>No connections yet</h3><p>Add each wallet, exchange account or bank account you hold crypto or cash in.<br>Importing a transactions CSV also adds the wallets it names.</p>
        <button class="bt" id="w-add2">+ Add Connection</button></div>`}`;
  $("#w-add").onclick = () => showWalletForm();
  $("#w-imp").onclick = importTransactionsCsv;
  $("#w-sync").onclick = () => refreshBalances($("#w-sync"));
  ct.querySelectorAll("[data-hist]").forEach((b) => (b.onclick = () => importHistory(ws.find((w) => w.id === b.dataset.hist), b)));
  ct.querySelectorAll("[data-chk]").forEach((b) => (b.onclick = () => balanceCheck(ws.find((w) => w.id === b.dataset.chk), b)));
  if ($("#w-add2")) $("#w-add2").onclick = () => showWalletForm();
  ct.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => showWalletForm(ws.find((w) => w.id === b.dataset.edit))));
  ct.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => deleteWallet(ws.find((w) => w.id === b.dataset.del), counts)));
  ct.querySelectorAll("[data-tx]").forEach((b) => (b.onclick = () => ((S.tx.wallet = b.dataset.tx), (S.tx.tab = "all"), go("transactions"))));
}

function showWalletForm(w) {
  const o = S.state.options;
  const opt = (list, cur, names = {}) => list.map((v) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(names[v] || v)}</option>`).join("");
  modal(
    w ? "Edit Wallet/Bank Connection" : "Add Wallet/Bank Connection",
    `<label>Connection Name</label><input name="name" required maxlength="80" value="${esc(w?.name)}" placeholder="e.g. Coinbase, Ledger Nano, Chase checking" />
     <div class="row2"><div><label>Type</label><select name="type">${opt(o.walletTypes, w?.type, WALLET_TYPE_NAMES)}</select></div>
     <div><label>Network</label><select name="network">${opt(o.networks, w?.network || "Ethereum")}</select></div></div>
     <label>Address</label><input name="address" maxlength="200" value="${esc(w?.address)}" placeholder="Public wallet address, e.g. 0x… for Ethereum (needed to read balances and import history)" />
     <label>Color</label><input name="color" type="color" value="${esc(w?.color || "#ff69b4")}" style="height:38px;padding:3px" />`,
    {
      okText: w ? "Save" : "Add Connection",
      onOk: async (f) => {
        const body = Object.fromEntries(f);
        await api(w ? "PUT" : "POST", w ? `/api/wallets/${w.id}` : "/api/wallets", body);
        toast(w ? "Connection saved" : `Added "${body.name}"`);
        refresh();
      },
    },
  );
}

function deleteWallet(w, counts) {
  const n = counts[w.name] || 0;
  modal("Delete wallet?", `<p>This deletes <b>${esc(w.name)}</b>${n ? ` and its <b>${plural(n, "transaction")}</b>. The transactions are deleted first, then the wallet` : ""}.</p>
    ${n ? `<p class="tm">This can't be undone. To keep a copy, press <a href="/api/backup">Download Backup</a> first.</p>` : ""}`, {
    okText: n ? `Delete wallet and ${plural(n, "transaction")}` : "Delete wallet",
    danger: true,
    onOk: async () => {
      const r = await api("DELETE", `/api/wallets/${w.id}`);
      toast(r.transactionsDeleted ? `Deleted "${w.name}" and ${plural(r.transactionsDeleted, "transaction")}` : `Deleted "${w.name}"`);
      refresh();
    },
  });
}

// ---------- Balance check (blockchain against software) ----------
const VERDICT = {
  MATCHED: ["grn", "✓ Correct"],
  MISSING_IN: ["red", "Software too low"],
  MISSING_OUT: ["red", "Software too high"],
  NOT_READ: ["", "Can't read"],
};
async function balanceCheck(w, btn) {
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Reading…";
  }
  let readError = null;
  try {
    await api("POST", `/api/wallets/${w.id}/check`);
  } catch (e) {
    readError = e.message;
  }
  let d;
  try {
    d = await api("GET", `/api/wallets/${w.id}/compare`);
  } catch (e) {
    toast(e.message);
    return;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
  // Redraw the card with the new reading first (redrawing closes any open window).
  if (!readError) await refresh();
  showBalanceCheck(w, d, readError);
}
function showBalanceCheck(w, d, readError) {
  const hints = (t) => {
    const out = [];
    const a = esc(t.asset);
    if (t.verdict === "MISSING_IN") {
      out.push(`The software shows <b>${qty(t.gap)} ${a} less</b> than the wallet really holds. Transactions that brought ${a} in (deposits, buys, swaps, rewards) are missing from the books.`);
      if (d.canImportHistory) out.push(`Press <b>Import history</b> and pick an earlier <b>From</b> date (or leave it empty) to bring in what's missing.`);
    }
    if (t.verdict === "MISSING_OUT") {
      out.push(`The software shows <b>${qty(t.gap)} ${a} more</b> than the wallet really holds. Transactions that took ${a} out (sends, sells, swaps, fees) are missing, or a transaction was added twice.`);
    }
    if (t.firstNegative) {
      const f = t.firstNegative;
      out.push(`⚠ In the software, the ${a} balance first went <b>below zero on ${esc(fmtDay(f.date))}</b>${f.txHash ? ` (transaction <span class="mono">${esc(short(f.txHash, 8))}</span>)` : ""}: more ${a} left than had come in. Something that brought ${a} in on or before that day is missing.${t.negatives > 1 ? ` The balance was below zero after ${plural(t.negatives, "transaction")}.` : ""}`);
    }
    if (t.duplicates) out.push(`${plural(t.duplicates, "transaction")} with ${a} look added twice (same transaction hash and amounts). Check them on Transactions.`);
    if (t.verdict === "NOT_READ")
      out.push(d.canImportHistory
        ? `The app couldn't read ${a} from the blockchain. It reads the coin, the main tokens, and tokens seen in <b>Import history</b>. Run Import history, then check again, or compare it by hand on a block explorer.`
        : `The app can't read ${a} on ${esc(d.network)}. Compare it by hand on a block explorer.`);
    if (t.verdict !== "MATCHED" && t.transactions) out.push(`<span class="tm">The software has ${plural(t.transactions, `${a} transaction`)}, from ${esc(fmtDay(t.first))} to ${esc(fmtDay(t.last))}.</span>`);
    if (t.verdict !== "MATCHED" && !t.transactions) out.push(`<span class="tm">The software has no ${a} transactions in this wallet.</span>`);
    return out;
  };
  const s = d.summary;
  const head = readError
    ? `<div class="err-box">The blockchain could not be read just now: ${esc(readError)}${d.readAt ? `<br>Showing the last reading, from ${esc(dt(d.readAt))} UTC.` : ""}</div>`
    : "";
  const verdictLine = !d.readAt ? ""
    : s.different ? `<p class="neg"><b>${plural(s.different, "token")} ${s.different === 1 ? "doesn't" : "don't"} match.</b> The blockchain balance is the correct one; the software is missing transactions for ${s.different === 1 ? "it" : "them"}.</p>`
    : s.matched ? `<p class="pos"><b>✓ The software matches the blockchain${s.notRead ? ` for every token that could be read` : ""}.</b> The balances are correct.</p>` : "";
  const body = `${head}
    <p class="tm" style="margin-top:0">The <b>blockchain</b> balance is what the wallet really holds right now, read from ${esc(d.network)}'s public API. The <b>software</b> balance is worked out from the transactions in your books for this wallet. If they match, your books are complete. If not, the blockchain is right and the books are missing something.</p>
    ${verdictLine}
    ${d.tokens.length ? `<div class="tw"><table><thead><tr><th>Token</th><th class="r">Blockchain (API)</th><th class="r">Software (books)</th><th class="r">Difference</th><th>Result</th></tr></thead><tbody>
      ${d.tokens.map((t) => {
        const h = hints(t);
        return `<tr><td><b>${esc(t.asset)}</b></td><td class="r">${qty(t.blockchain)}</td><td class="r">${qty(t.software)}</td>
          <td class="r ${t.difference !== null && num(t.difference) ? "neg" : "tm"}">${t.difference === null ? "—" : (num(t.difference) > 0 ? "+" : "") + qty(t.difference)}</td>
          <td><span class="chip ${VERDICT[t.verdict][0]}">${VERDICT[t.verdict][1]}</span></td></tr>
          ${h.length ? `<tr class="bc-hint"><td colspan="5">${h.map((x) => `<div>${x}</div>`).join("")}</td></tr>` : ""}`;
      }).join("")}
    </tbody></table></div>
    <p class="tm" style="font-size:12px">Difference = software − blockchain. Read ${d.readAt ? `${esc(dt(d.readAt))} UTC` : "never"}${d.source ? ` from ${esc(d.source)}` : ""}. The software balance counts transactions up to that moment. Differences up to ${esc(d.tolerance)} count as a match (Settings).</p>`
    : `<div class="empty">${d.readable.ok ? "Nothing read yet." : esc(d.readable.why)}</div>`}
    ${d.range.transactions ? `<p class="tm" style="font-size:12px">All transactions in the software for this wallet: ${plural(d.range.transactions, "transaction")}, from ${esc(fmtDay(d.range.first))} to ${esc(fmtDay(d.range.last))}.</p>` : `<p class="tm" style="font-size:12px">The software has no transactions for this wallet yet.</p>`}`;
  const extra = `${d.canImportHistory && d.readable.ok ? `<button type="button" class="bt bt-g" data-bc="hist">Import history</button>` : ""}<button type="button" class="bt bt-g" data-bc="tx">View transactions</button><button type="button" class="bt bt-g" data-bc="again">⟳ Read again</button>`;
  const m = modal(`Balance check: ${w.name}`, body, { cancelText: "Close", extra, full: true });
  const on = (k, fn) => {
    const b = m.root.querySelector(`[data-bc="${k}"]`);
    if (b) b.onclick = fn;
  };
  on("again", (e) => balanceCheck(w, e.currentTarget));
  on("tx", () => (closeModal(), (S.tx.wallet = w.name), (S.tx.tab = "all"), go("transactions")));
  on("hist", () => (closeModal(), importHistory(w, $(`[data-hist="${w.id}"]`) || document.createElement("button"))));
}

// ---------- Imports ----------
async function importTransactionsCsv() {
  const f = await pickFile();
  if (!f) return;
  const r = await api("POST", "/api/transactions/import", await f.text(), "text/csv");
  if (r.issues.length)
    return modal("Nothing was imported", `<p>Fix these rows in <b>${esc(f.name)}</b> and import the file again. A file with any problem imports nothing, so your books never hold half a file.</p>
      <div class="err-box">${r.issues.slice(0, 50).map((i) => `Row ${i.row}: ${esc(i.message)}`).join("\n")}${r.issues.length > 50 ? `\n…and ${r.issues.length - 50} more` : ""}</div>`, { cancelText: "Close" });
  toast(`Imported ${plural(r.imported, "transaction")} from ${f.name}`);
  go("transactions");
}
async function importPricesCsv() {
  const f = await pickFile();
  if (!f) return;
  const r = await api("POST", "/api/prices/import", await f.text(), "text/csv");
  if (r.issues.length)
    return modal("Nothing was imported", `<p>Fix these rows in <b>${esc(f.name)}</b> (columns Asset, Date as YYYY-MM-DD, Price) and import again.</p>
      <div class="err-box">${r.issues.slice(0, 50).map((i) => `Row ${i.row}: ${esc(i.message)}`).join("\n")}</div>`, { cancelText: "Close" });
  toast(`Imported ${plural(r.imported, "price")} from ${f.name}`);
  refresh();
}
async function loadSample() {
  try {
    const r = await api("POST", "/api/sample");
    toast(`Loaded ${plural(r.transactions, "sample transaction")} and ${plural(r.prices, "price")}`);
    go("dashboard");
  } catch (e) {
    toast(e.message);
  }
}

// ---------- Transactions ----------
const TABS = [
  ["all", "All", () => true],
  ["uncat", "Uncategorized", (r) => !r.status.categorized],
  ["cat", "Categorized", (r) => r.status.categorized],
  ["price", "Price needed", (r) => r.status.priceNeeded],
  ["review", "To review", (r) => r.status.review],
];
function txMatches(r) {
  const s = S.tx.search.trim().toLowerCase();
  if (S.tx.asset && ![r.sent?.asset, r.received?.asset, r.fee?.asset].includes(S.tx.asset)) return false;
  if (S.tx.wallet && r.wallet !== S.tx.wallet) return false;
  if (!s) return true;
  const hay = [r.date, r.type, TYPE_NAMES[r.type], r.wallet, r.sent?.asset, r.received?.asset, r.sent?.amount, r.received?.amount,
    r.label, r.category, accountName(r.category), contactName(r.contactId), r.description, r.txHash, r.source].join(" ").toLowerCase();
  return s.split(/\s+/).every((w) => hay.includes(w));
}
const accountName = (code) => S.state.accounts.find((a) => a.code === code)?.name || "";
const contactName = (id) => S.state.contacts.find((c) => c.id === id)?.name || "";

async function renderTransactions(ct) {
  const [data, spam] = await Promise.all([api("GET", "/api/transactions"), api("GET", "/api/spam")]);
  S.tx.rows = data.rows;
  S.spam = spam;
  const ids = new Set(S.tx.rows.map((r) => r.id));
  S.tx.selected = new Set([...S.tx.selected].filter((id) => ids.has(id)));
  $("#tb-center").innerHTML = `<input class="search" id="tx-search" placeholder="🔍 Search date, asset, wallet, hash, note…" value="${esc(S.tx.search)}" />
    <button class="bt bt-g" id="tx-more">⚡ More Actions ▾</button><button class="bt" id="tx-add">+ Add Transaction</button>`;
  $("#tx-search").oninput = (e) => ((S.tx.search = e.target.value), drawTxTable());
  $("#tx-add").onclick = () => showTxForm();
  $("#tx-more").onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      { head: "Import", items: [["⬆ Import transactions CSV", importTransactionsCsv], ["⬆ Import prices CSV", importPricesCsv], ["⬇ Download the CSV template", () => (location.href = "/examples/transactions.csv")]] },
      { head: "Export", items: [["↓ Export CSV", () => (location.href = "/api/transactions.csv")]] },
      { head: "Fake tokens", items: [[`🚫 Review fake and spam tokens (${S.spam.rows.length})`, showSpam]] },
      ...(S.tx.rows.length ? [] : [{ head: "Try it", items: [["Load sample data", loadSample]] }]),
    ]);
  };
  const assets = [...new Set(S.tx.rows.flatMap((r) => [r.sent?.asset, r.received?.asset, r.fee?.asset]).filter(Boolean))].sort();
  const nSpam = S.spam.rows.length;
  ct.innerHTML = `${nSpam ? `<div class="card" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 14px">
      <span class="chip red">🚫 ${plural(nSpam, "fake or spam token transfer")}</span>
      <span class="tm">kept out of your books, balances and reports.</span>
      <button class="bt bt-g bt-sm" id="tx-spam">Review</button></div>` : ""}
    <div class="tabs" id="tx-tabs"></div>
    <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap;align-items:center">
      <select id="tx-asset" style="width:auto"><option value="">All tokens</option>${assets.map((a) => `<option ${a === S.tx.asset ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
      <select id="tx-wallet" style="width:auto"><option value="">All wallets</option>${S.state.wallets.map((w) => `<option ${w.name === S.tx.wallet ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</select>
      <button class="bt bt-g bt-sm" id="tx-clear">Clear filters</button><span class="tm" id="tx-count"></span></div>
    <div class="card" style="padding:0"><div class="tw" id="tx-table"></div></div>`;
  if (nSpam) $("#tx-spam").onclick = showSpam;
  $("#tx-asset").onchange = (e) => ((S.tx.asset = e.target.value), drawTxTable());
  $("#tx-wallet").onchange = (e) => ((S.tx.wallet = e.target.value), drawTxTable());
  $("#tx-clear").onclick = () => {
    Object.assign(S.tx, { search: "", asset: "", wallet: "" });
    renderTransactions(ct);
  };
  drawTxTable();
}

/** Fake and spam token transfers set aside by Import history, with a "Not spam" button per token. */
async function showSpam() {
  const d = await api("GET", "/api/spam");
  const rows = d.rows;
  const body = rows.length
    ? `<p>These token transfers were found on the blockchain but are <b>not</b> in your books, balances or reports, because the token looks fake. The usual trick: a scammer makes their own token called "USDC" or "USDT" and sends it to you, often from an address that looks like one you use. Only the official contracts count as real USDC, USDT, PYUSD, DAI, WETH and WBTC.</p>
      <p class="tm">If one of these is a real token you own, press <b>Not spam</b>: all its transfers go into your books and it is trusted from then on.</p>
      <div class="tw" style="max-height:60vh"><table><thead><tr><th>Date</th><th>Wallet/Bank</th><th class="r">Amount</th><th style="min-width:170px">Why</th><th>Token contract</th><th></th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td class="mono">${esc(dt(x.date))}<div class="tm" title="${esc(x.txHash)}">${esc(short(x.txHash, 5))}</div></td><td>${esc(x.wallet)}</td>
        <td class="r"><span class="${x.direction === "in" ? "pos" : "neg"}">${x.direction === "in" ? "+" : "−"}${qty(x.amount)} ${esc(x.asset)}</span>${x.tokenName ? `<div class="tm">${esc(x.tokenName)}</div>` : ""}</td>
        <td>${esc(x.reason)}</td><td class="mono" title="${esc(x.contract)}">${esc(short(x.contract, 6))}</td>
        <td style="white-space:nowrap"><button type="button" class="bt bt-g bt-sm" data-trust="${esc(x.id)}">Not spam</button></td></tr>`).join("")}
      </tbody></table></div>`
    : `<p>No fake or spam tokens found. When <b>Import history</b> finds a token that pretends to be USDC, USDT or another well-known coin, or one whose name advertises a website, it is set aside here instead of going into your books.</p>`;
  modal("Fake and spam tokens", body, { cancelText: "Close", wide: true });
  $("#mform").onclick = async (e) => {
    const b = e.target.closest("[data-trust]");
    if (!b) return;
    const x = rows.find((r) => r.id === b.dataset.trust);
    b.disabled = true;
    try {
      const r = await api("POST", `/api/spam/${x.id}/trust`);
      toast(`${x.asset} marked as not spam: ${plural(r.booked, "transfer")} added to your books`);
      await refresh();
      showSpam();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  };
}

function drawTxTable() {
  const base = S.tx.rows.filter(txMatches);
  $("#tx-tabs").innerHTML = TABS.map(([k, name, f]) => `<button class="tab ${S.tx.tab === k ? "act" : ""}" data-tab="${k}">${name} (${base.filter(f).length})</button>`).join("");
  $("#tx-tabs").querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => ((S.tx.tab = b.dataset.tab), drawTxTable())));
  const rows = base.filter(TABS.find((t) => t[0] === S.tx.tab)[2]);
  S.tx.visible = rows;
  $("#tx-count").textContent = `${plural(rows.length, "transaction")} shown`;
  const leg = (a, sign) => (a ? `<div class="${sign > 0 ? "pos" : "neg"}">${sign > 0 ? "+" : "−"}${qty(a.amount)} ${esc(a.asset)}</div>` : "");
  if (!S.tx.rows.length) {
    $("#tx-table").innerHTML = `<div class="empty"><h3>No transactions yet</h3><p>Add wallets on the Wallet/Bank Connection page, import a CSV, or try the sample data.</p>
      <button class="bt" onclick="go('wallets')">Wallet/Bank Connection</button><button class="bt bt-g" id="t-i">⬆ Import transactions CSV</button><button class="bt bt-g" id="t-s">Load sample data</button></div>`;
    $("#t-i").onclick = importTransactionsCsv;
    $("#t-s").onclick = loadSample;
    updateBulkBar();
    return;
  }
  const allSel = rows.length && rows.every((r) => S.tx.selected.has(r.id));
  $("#tx-table").innerHTML = rows.length
    ? `<table><thead><tr><th><input type="checkbox" id="sel-all" ${allSel ? "checked" : ""} style="width:auto" /></th><th>Date</th><th>Type</th><th>Txn Hash</th><th>Asset</th><th>Wallet/Bank</th>
      <th class="r">Amount (token units)</th><th class="r">Running Balance</th><th class="r">Price</th><th class="r">Value</th><th class="r">Fee</th><th>Label</th><th>Category</th><th>Source</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="clk ${S.tx.selected.has(r.id) ? "sel" : ""}" data-id="${esc(r.id)}">
        <td><input type="checkbox" data-sel="${esc(r.id)}" ${S.tx.selected.has(r.id) ? "checked" : ""} style="width:auto" /></td>
        <td class="mono">${esc(dt(r.date))}</td>
        <td><span class="chip">${esc(TYPE_NAMES[r.type] || r.type)}</span>${r.status.priceNeeded ? ` <span class="chip yel">price needed</span>` : ""}${r.status.review ? ` <span class="chip red">review</span>` : ""}</td>
        <td class="mono" title="${esc(r.txHash)}">${esc(short(r.txHash || "", 5)) || "—"}</td>
        <td><b>${esc(r.asset)}</b></td><td>${esc(r.wallet)}</td>
        <td class="r">${leg(r.sent, -1)}${leg(r.received, 1)}</td>
        <td class="r">${qty(r.runningBalance)}</td>
        <td class="r">${price(r.price)}</td><td class="r">${usd(r.value)}</td>
        <td class="r">${r.fee ? `${qty(r.fee.amount)} ${esc(r.fee.asset)}${r.feeValue && r.fee.asset !== S.state.settings.baseCurrency ? `<div class="tm">${usd(r.feeValue)}</div>` : ""}` : "—"}</td>
        <td>${r.label ? `<span class="chip pink">${esc(r.label)}</span>` : ""}</td>
        <td>${r.category ? `<span class="chip grn" title="${esc(accountName(r.category))}">${esc(r.category)}</span>` : `<span class="tm">—</span>`}</td>
        <td class="tm">${esc(r.source)}</td>
        <td style="white-space:nowrap"><button class="bt bt-g bt-sm" data-ed="${esc(r.id)}" title="Edit">✎</button><button class="bt bt-g bt-sm" data-rm="${esc(r.id)}" title="Delete">✕</button></td>
      </tr>`).join("")}</tbody></table>`
    : `<div class="empty">Nothing matches these filters.</div>`;
  const tb = $("#tx-table");
  tb.onclick = (e) => {
    const sel = e.target.closest("[data-sel]");
    if (sel) {
      sel.checked ? S.tx.selected.add(sel.dataset.sel) : S.tx.selected.delete(sel.dataset.sel);
      sel.closest("tr").classList.toggle("sel", sel.checked);
      return updateBulkBar();
    }
    if (e.target.id === "sel-all") {
      rows.forEach((r) => (e.target.checked ? S.tx.selected.add(r.id) : S.tx.selected.delete(r.id)));
      return drawTxTable();
    }
    const ed = e.target.closest("[data-ed]");
    if (ed) return showTxForm(S.tx.rows.find((r) => r.id === ed.dataset.ed));
    const rm = e.target.closest("[data-rm]");
    if (rm) return confirmDelete([rm.dataset.rm]);
    const tr = e.target.closest("tr[data-id]");
    if (tr) showTxDrawer(tr.dataset.id);
  };
  updateBulkBar();
}

function closeDrawer() {
  $("#drawer").hidden = true;
  document.body.classList.remove("drawer-open");
}
function showTxDrawer(id) {
  const r = S.tx.rows.find((x) => x.id === id);
  if (!r) return;
  const d = $("#drawer");
  const leg = (a) => (a ? `${qty(a.amount)} ${esc(a.asset)}` : "—");
  d.hidden = false;
  document.body.classList.add("drawer-open");
  d.innerHTML = `<div class="modal-h"><h3>${esc(TYPE_NAMES[r.type] || r.type)} · ${esc(day(r.date))}</h3><button class="bt bt-g bt-sm" id="dr-x">✕</button></div>
    <p class="tm" style="margin-top:0">${esc(r.description || "No description")}</p>
    ${r.warnings.length ? `<div class="err-box" style="border-color:var(--yel);color:var(--yel);background:rgba(255,212,121,.08)">${r.warnings.map(esc).join("\n")}</div>` : ""}
    <h4>Details</h4>
    <dl><dt>Date (UTC)</dt><dd class="mono">${esc(dt(r.date))}</dd><dt>Wallet/Bank</dt><dd>${esc(r.wallet)}</dd>
    <dt>Sent</dt><dd>${leg(r.sent)}</dd><dt>Received</dt><dd>${leg(r.received)}</dd><dt>Fee</dt><dd>${leg(r.fee)}${r.feeValue ? ` (${usd(r.feeValue)})` : ""}</dd>
    <dt>Price</dt><dd>${price(r.price)}</dd><dt>Value</dt><dd>${usd(r.value)}</dd><dt>Running balance</dt><dd>${qty(r.runningBalance)} ${esc(r.asset)}</dd>
    <dt>Txn hash</dt><dd class="mono">${esc(r.txHash || "—")}</dd><dt>Source</dt><dd>${esc(r.source)}</dd></dl>
    <h4>Categorise</h4>
    <dl><dt>Category</dt><dd>${r.category ? `${esc(r.category)} ${esc(accountName(r.category))}` : `<span class="warn">Uncategorized</span>`}</dd>
    <dt>Label</dt><dd>${esc(r.label || "—")}</dd><dt>Contact</dt><dd>${esc(contactName(r.contactId) || "—")}</dd></dl>
    <div style="display:flex;gap:8px;margin-top:14px"><button class="bt" id="dr-ed">Edit</button><button class="bt bt-g" id="dr-rm">Delete</button></div>`;
  $("#dr-x").onclick = closeDrawer;
  $("#dr-ed").onclick = () => showTxForm(r);
  $("#dr-rm").onclick = () => confirmDelete([r.id]);
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeDrawer();
    closeMenus();
    closeModal();
  }
});

function showTxForm(r) {
  const st = S.state;
  if (!st.wallets.length) return modal("Add a wallet first", `<p>Every transaction belongs to a wallet or bank connection. Add one on the Wallet/Bank Connection page first.</p>`, { okText: "Add Connection", onOk: () => setTimeout(() => showWalletForm()) });
  const legRow = (name, a, label) => `<div class="row3"><div><label>${label} amount</label><input name="${name}Amount" inputmode="decimal" value="${esc(a?.amount)}" placeholder="0.00" /></div>
    <div><label>${label} currency</label><input name="${name}Asset" value="${esc(a?.asset)}" placeholder="BTC, ETH, USD…" /></div></div>`;
  const local = r ? r.date.slice(0, 16) : new Date().toISOString().slice(0, 16);
  modal(
    r ? "Edit Transaction" : "Add Transaction",
    `<div class="row2"><div><label>Date and time (UTC)</label><input name="date" type="datetime-local" required value="${esc(local)}" /></div>
     <div><label>Wallet/Bank</label><select name="wallet">${st.wallets.map((w) => `<option ${w.name === (r?.wallet || S.tx.wallet) ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</select></div></div>
     ${legRow("sent", r?.sent, "Sent")}${legRow("received", r?.received, "Received")}${legRow("fee", r?.fee, "Fee")}
     <div class="row2"><div><label>Value in ${esc(st.settings.baseCurrency)} (optional)</label><input name="value" inputmode="decimal" value="${esc(r?.storedValue)}" placeholder="Market value if known" /></div>
     <div><label>Label</label><select name="label"><option value="">None</option>${st.options.labels.map((l) => `<option ${l === r?.label ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div></div>
     <div class="row2"><div><label>Category</label><select name="category"><option value="">Uncategorized</option>${st.accounts.map((a) => `<option value="${esc(a.code)}" ${a.code === r?.category ? "selected" : ""}>${esc(a.code)} ${esc(a.name)}</option>`).join("")}</select></div>
     <div><label>Contact</label><select name="contactId"><option value="">None</option>${st.contacts.map((c) => `<option value="${esc(c.id)}" ${c.id === r?.contactId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></div></div>
     <label>Txn hash</label><input name="txHash" value="${esc(r?.txHash)}" />
     <label>Description</label><input name="description" value="${esc(r?.description)}" />`,
    {
      okText: r ? "Save" : "Add Transaction",
      onOk: async (f) => {
        const v = Object.fromEntries(f);
        const leg = (k) => (v[`${k}Amount`] || v[`${k}Asset`] ? { amount: v[`${k}Amount`].replace(/,/g, ""), asset: v[`${k}Asset`] } : undefined);
        const body = {
          date: `${v.date}:00Z`, wallet: v.wallet, sent: leg("sent"), received: leg("received"), fee: leg("fee"),
          value: v.value ? v.value.replace(/,/g, "") : undefined, label: v.label || undefined, category: v.category || undefined,
          contactId: v.contactId || undefined, txHash: v.txHash || undefined, description: v.description || undefined,
        };
        await api(r ? "PUT" : "POST", r ? `/api/transactions/${r.id}` : "/api/transactions", body);
        toast(r ? "Transaction saved" : "Transaction added");
        refresh();
      },
    },
  );
}

function confirmDelete(ids) {
  modal(ids.length === 1 ? "Delete transaction?" : `Delete ${ids.length} transactions?`, `<p>This removes ${ids.length === 1 ? "it" : "them"} from your books. The change is written to the audit trail.</p>`, {
    okText: "Delete",
    danger: true,
    onOk: async () => {
      await api("POST", "/api/transactions/bulk", { ids, action: "delete" });
      ids.forEach((id) => S.tx.selected.delete(id));
      toast(`Deleted ${plural(ids.length, "transaction")}`);
      refresh();
    },
  });
}

function updateBulkBar() {
  const bar = $("#bulk-bar");
  const n = S.tx.selected.size;
  if (S.view !== "transactions" || !n) return void (bar.hidden = true);
  bar.hidden = false;
  const visible = S.tx.visible || [];
  bar.innerHTML = `<b>${n} selected</b>${visible.length > n ? `<button class="bt bt-g bt-sm" id="bb-all">Select all ${visible.length} in this list</button>` : ""}
    <button class="bt bt-sm" id="bb-act">Actions ▾</button><button class="bt bt-g bt-sm" id="bb-x" title="Clear selection">✕</button>`;
  if ($("#bb-all")) $("#bb-all").onclick = () => (visible.forEach((r) => S.tx.selected.add(r.id)), drawTxTable());
  $("#bb-x").onclick = () => (S.tx.selected.clear(), drawTxTable());
  $("#bb-act").onclick = (e) => {
    e.stopPropagation();
    const ids = [...S.tx.selected];
    openMenu(e.currentTarget, [
      { head: "Selection", items: [
        ["Categorize…", () => bulkPick("Categorize", "categorize", ids, S.state.accounts.map((a) => [a.code, `${a.code} ${a.name}`]), "Uncategorized")],
        ["Set contact…", () => bulkPick("Set contact", "contact", ids, S.state.contacts.map((c) => [c.id, c.name]), "None")],
        ["Set label…", () => bulkPick("Set label", "label", ids, S.state.options.labels.map((l) => [l, l]), "None")],
        ["Uncategorise", () => bulkApply("categorize", ids, "")],
        ["Delete…", () => confirmDelete(ids)],
      ] },
    ]);
  };
}
function bulkPick(title, action, ids, options, noneText) {
  modal(`${title}: ${plural(ids.length, "transaction")}`, `<label>${esc(title)}</label><select name="v"><option value="">${esc(noneText)}</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select>`, {
    okText: "Apply",
    onOk: (f) => bulkApply(action, ids, f.get("v")),
  });
}
async function bulkApply(action, ids, value) {
  const r = await api("POST", "/api/transactions/bulk", { ids, action, value: value || undefined });
  S.tx.selected.clear();
  toast(`Updated ${plural(r.changed, "transaction")}`);
  refresh();
}

// ---------- Contacts ----------
async function renderContacts(ct) {
  const cs = S.state.contacts;
  const tx = await api("GET", "/api/transactions");
  const used = {};
  for (const r of tx.rows) if (r.contactId) used[r.contactId] = (used[r.contactId] || 0) + 1;
  ct.innerHTML = `<div class="ph"><div><h2>Contacts</h2><div class="sub">Customers, vendors, exchanges and protocols you deal with · ${plural(cs.length, "contact")}</div></div>
    <div class="acts"><button class="bt" id="c-add">+ Add Contact</button></div></div>
    <div class="card" style="padding:0">${cs.length ? `<div class="tw"><table><thead><tr><th>Contact ID</th><th>Name</th><th>Email</th><th>Notes</th><th class="r">Transactions</th><th></th></tr></thead><tbody>
      ${cs.map((c) => `<tr><td class="mono">${esc(c.contactId)}</td><td><b>${esc(c.name)}</b></td><td>${esc(c.email) || "—"}</td><td class="tm">${esc(c.notes)}</td><td class="r">${used[c.id] || 0}</td>
        <td style="white-space:nowrap"><button class="bt bt-g bt-sm" data-ed="${esc(c.id)}">✎</button><button class="bt bt-g bt-sm" data-rm="${esc(c.id)}">✕</button></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><h3>No contacts yet</h3><p>Add the people and companies you pay or get paid by, then set them on transactions.</p></div>`}</div>`;
  $("#c-add").onclick = () => showContactForm();
  ct.querySelectorAll("[data-ed]").forEach((b) => (b.onclick = () => showContactForm(cs.find((c) => c.id === b.dataset.ed))));
  ct.querySelectorAll("[data-rm]").forEach(
    (b) =>
      (b.onclick = () => {
        const c = cs.find((x) => x.id === b.dataset.rm);
        modal("Delete contact?", `<p>Delete <b>${esc(c.name)}</b>?</p>`, { okText: "Delete", danger: true, onOk: async () => (await api("DELETE", `/api/contacts/${c.id}`), toast("Contact deleted"), refresh()) });
      }),
  );
}
function showContactForm(c) {
  modal(c ? "Edit Contact" : "Add Contact", `<label>Name</label><input name="name" required value="${esc(c?.name)}" />
    <label>Email</label><input name="email" type="email" value="${esc(c?.email)}" /><label>Notes</label><textarea name="notes" rows="3">${esc(c?.notes)}</textarea>`, {
    okText: c ? "Save" : "Add Contact",
    onOk: async (f) => {
      await api(c ? "PUT" : "POST", c ? `/api/contacts/${c.id}` : "/api/contacts", Object.fromEntries(f));
      toast(c ? "Contact saved" : "Contact added");
      refresh();
    },
  });
}

// ---------- Categories (chart of accounts) ----------
async function renderCategories(ct) {
  const as = S.state.accounts;
  const groups = S.state.options.accountGroups;
  const tx = await api("GET", "/api/transactions");
  const used = {};
  for (const r of tx.rows) if (r.category) used[r.category] = (used[r.category] || 0) + 1;
  ct.innerHTML = `<div class="ph"><div><h2>Chart of Accounts</h2><div class="sub">${plural(as.length, "GL account")} across ${groups.length} groups · categorise transactions to these accounts</div></div>
    <div class="acts"><button class="bt" id="a-add">+ Add Account</button></div></div>
    ${groups.map((g, gi) => {
      const list = as.filter((a) => a.group === g);
      return `<div class="card" style="animation-delay:${gi * 0.05}s"><h3>${esc(g)} (${list.length})</h3>
        ${list.length ? `<div class="tw"><table><thead><tr><th style="width:110px">Code</th><th>Account Name</th><th class="r">Transactions</th><th style="width:90px"></th></tr></thead><tbody>
        ${list.map((a) => `<tr><td class="mono">${esc(a.code)}</td><td>${esc(a.name)}</td><td class="r">${used[a.code] || 0}</td>
          <td style="white-space:nowrap"><button class="bt bt-g bt-sm" data-ed="${esc(a.id)}">✎</button><button class="bt bt-g bt-sm" data-rm="${esc(a.id)}">✕</button></td></tr>`).join("")}
        </tbody></table></div>` : `<div class="tm">No accounts in this group.</div>`}</div>`;
    }).join("")}`;
  $("#a-add").onclick = () => showAccountForm();
  ct.querySelectorAll("[data-ed]").forEach((b) => (b.onclick = () => showAccountForm(as.find((a) => a.id === b.dataset.ed))));
  ct.querySelectorAll("[data-rm]").forEach(
    (b) =>
      (b.onclick = () => {
        const a = as.find((x) => x.id === b.dataset.rm);
        modal("Delete account?", `<p>Delete <b>${esc(a.code)} ${esc(a.name)}</b>?</p>`, { okText: "Delete", danger: true, onOk: async () => (await api("DELETE", `/api/accounts/${a.id}`), toast("Account deleted"), refresh()) });
      }),
  );
}
function showAccountForm(a) {
  modal(a ? "Edit Account" : "Add Account", `<div class="row2"><div><label>Code</label><input name="code" required inputmode="numeric" value="${esc(a?.code)}" placeholder="e.g. 6500" /></div>
    <div><label>Group</label><select name="group">${S.state.options.accountGroups.map((g) => `<option ${g === a?.group ? "selected" : ""}>${esc(g)}</option>`).join("")}</select></div></div>
    <label>Account Name</label><input name="name" required value="${esc(a?.name)}" />`, {
    okText: a ? "Save" : "Add Account",
    onOk: async (f) => {
      await api(a ? "PUT" : "POST", a ? `/api/accounts/${a.id}` : "/api/accounts", Object.fromEntries(f));
      toast(a ? "Account saved" : "Account added");
      refresh();
    },
  });
}

// ---------- Theme and start ----------
// Appearance: "system" follows the computer's light/dark setting; saved in this browser only.
function applyTheme(pref) {
  const t = pref === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : pref;
  document.documentElement.dataset.theme = t;
  $("#theme-toggle").textContent = t === "dark" ? "☾" : "☀";
}
applyTheme(localStorage.getItem("cl-theme") || "dark");
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => localStorage.getItem("cl-theme") === "system" && applyTheme("system"));
$("#theme-toggle").onclick = () => {
  const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("cl-theme", t);
  applyTheme(t);
};

// ---------- Reports ----------
const REPORT_TABS = [
  ["balance", "📊 Balance Report"], ["balance-sheet", "🏦 Balance Sheet"], ["pnl", "📈 Profit & Loss"],
  ["trial", "📒 Trial Balance & Ledger"], ["journal", "📝 Journal Entry Report"], ["categories", "🏷️ Categorized Transactions"],
  ["data", "🗃️ Raw & Processed Data"],
];
S.rep = { tab: "balance", scope: "all", from: "", to: "", asOf: "", catBy: "category", catSel: null, dataView: "raw", dataWallet: "", dataToken: "" };
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v !== undefined && v !== null)).toString();
// A journal line is a debit when it has a debit amount, or (at zero value) when it adds quantity.
const isDr = (l) => num(l.debit) > 0 || (!num(l.credit) && num(l.quantity) > 0);
const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

async function renderReports(ct) {
  const R = S.rep;
  const tx = await api("GET", "/api/transactions");
  const assets = [...new Set(tx.rows.flatMap((r) => [r.sent?.asset, r.received?.asset]).filter(Boolean))].sort();
  const params = R.tab === "balance-sheet" ? { scope: R.scope, asOf: R.asOf } : R.tab === "categories" ? {}
    : R.tab === "data" ? { wallet: R.dataWallet, token: R.dataToken, from: R.from, to: R.to } : { scope: R.scope, from: R.from, to: R.to };
  const endpoint = R.tab === "data" ? (R.dataView === "processed" ? "processed-data" : "raw-data") : R.tab;
  const d = await api("GET", `/api/reports/${endpoint}?${qs(params)}`);
  const csvUrl = `/api/reports/${endpoint}?${qs({ ...params, format: "csv" })}`;
  const scopeSel = `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap"><span class="tm">View by:</span>
    <select id="rp-scope" style="width:auto"><option value="all">🌐 Full Portfolio</option>
      <optgroup label="Per Wallet…">${S.state.wallets.map((w) => `<option value="wallet:${esc(w.name)}" ${R.scope === "wallet:" + w.name ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</optgroup>
      <optgroup label="Per Asset Group…">${assets.map((a) => `<option value="asset:${esc(a)}" ${R.scope === "asset:" + a ? "selected" : ""}>${esc(a)}</option>`).join("")}</optgroup></select></div>`;
  const dates = R.tab === "balance-sheet"
    ? `<label style="margin:0">As of Date</label><input type="date" id="rp-asof" value="${esc(d.asOf)}" style="width:auto" />`
    : R.tab === "categories" ? "" : `<label style="margin:0">From</label><input type="date" id="rp-from" value="${esc(d.from)}" style="width:auto" /><label style="margin:0">To</label><input type="date" id="rp-to" value="${esc(d.to)}" style="width:auto" />`;
  const sub = {
    balance: () => `${esc(d.from)} → ${esc(d.to)} · ${esc(d.scope)} · ${plural(d.rows.length, "token")}`,
    "balance-sheet": () => `As of ${esc(d.asOf)} · ${esc(d.scope)} · at cost, with market value as a memo`,
    pnl: () => `${esc(d.from)} → ${esc(d.to)} · ${esc(d.scope)} · ${plural(d.activity.length, "categorized txn")}`,
    trial: () => `${esc(d.scope)} · ${plural(d.entries, "entry").replace("entrys", "entries")} · ${plural(d.accounts, "GL account")}`,
    journal: () => `${esc(d.from)} → ${esc(d.to)} · ${esc(d.scope)} · ${plural(d.entries.length, "entry").replace("entrys", "entries")}`,
    categories: () => `${plural(d.tiles.categorized, "categorized transaction")} grouped by category and contact`,
    data: () => `${esc(d.from)} → ${esc(d.to)} · ${esc(d.scope)} · ${plural(d.rows.length, "transaction")} · ${R.dataView === "processed" ? "after the app's processing" : "exactly as imported, unchanged"}`,
  }[R.tab]();
  const dataSel = R.tab === "data" ? `<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap">
    <span class="tm">Wallet:</span><select id="rp-dwallet" style="width:auto"><option value="">🌐 All wallets</option>${d.choices.wallets.map((w) => `<option value="${esc(w)}" ${R.dataWallet === w ? "selected" : ""}>${esc(w)}</option>`).join("")}</select>
    <span class="tm" style="margin-left:8px">Token:</span><select id="rp-dtoken" style="width:auto"><option value="">🪙 All tokens</option>${d.choices.tokens.map((a) => `<option value="${esc(a)}" ${R.dataToken === a ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>
    ${R.dataWallet || R.dataToken ? `<button class="bt bt-g" id="rp-dclear">✕ Clear filters</button>` : ""}</div>` : "";
  ct.innerHTML = `${R.tab === "categories" ? "" : R.tab === "data" ? dataSel : scopeSel}
    <div class="tabs">${REPORT_TABS.map(([k, n]) => `<button class="tab ${R.tab === k ? "act" : ""}" data-rt="${k}">${n}</button>`).join("")}</div>
    <div class="ph"><div><h2>${esc(d.title)}</h2><div class="sub">${sub}</div></div>
      <div class="acts" style="align-items:center">${dates}<a class="bt bt-g" href="${csvUrl}">⬇ Export CSV</a></div></div>
    <div id="rp-body"></div>`;
  ct.querySelectorAll("[data-rt]").forEach((b) => (b.onclick = () => ((R.tab = b.dataset.rt), renderReports(ct))));
  if ($("#rp-scope")) $("#rp-scope").onchange = (e) => ((R.scope = e.target.value), renderReports(ct));
  if ($("#rp-dwallet")) $("#rp-dwallet").onchange = (e) => ((R.dataWallet = e.target.value), renderReports(ct));
  if ($("#rp-dtoken")) $("#rp-dtoken").onchange = (e) => ((R.dataToken = e.target.value), renderReports(ct));
  if ($("#rp-dclear")) $("#rp-dclear").onclick = () => ((R.dataWallet = ""), (R.dataToken = ""), renderReports(ct));
  for (const [id, k] of [["rp-from", "from"], ["rp-to", "to"], ["rp-asof", "asOf"]])
    if ($("#" + id)) $("#" + id).onchange = (e) => ((R[k] = e.target.value), renderReports(ct));
  const body = $("#rp-body");
  ({ balance: rpBalance, "balance-sheet": rpBalanceSheet, pnl: rpPnl, trial: rpTrial, journal: rpJournal, categories: rpCategories, data: rpData })[R.tab](body, d, ct);
}

const tileHtml = (l, v, s, cls = "") => `<div class="tile"><div class="st-l">${l}</div><div class="st-v ${cls}">${v}</div><div class="st-s">${s}</div></div>`;

function rpBalance(el, d) {
  const t = d.tiles;
  el.innerHTML = `<div class="tiles">
      ${tileHtml("Total Market Value", usd(t.totalMarketValue), t.unpriced.length ? `<span class="warn">Not priced: ${esc(t.unpriced.join(", "))}</span>` : "At the latest recorded prices")}
      ${tileHtml("Period Transactions", t.periodTransactions.toLocaleString(), `${t.beforePeriod.toLocaleString()} before period`)}
      ${tileHtml("Tokens", t.tokens, `${t.withBalance} with balance`)}
      ${tileHtml("Reconciliation", t.reconciled === null ? "—" : t.reconciled ? "✓ Reconciled" : `⚠ ${t.mismatched} off`, t.reconciled === null ? "Not available for one wallet with universal pooling" : "Formula vs ledger", t.reconciled === false ? "neg" : t.reconciled ? "pos" : "")}
    </div>
    <div class="card" style="padding:10px 16px"><span class="tm">Ending Balance</span> <b>=</b> Opening <b>+</b> Inflows <b>−</b> Outflows <b>+</b> Transfers In <b>−</b> Transfers Out <b>−</b> Fees</div>
    <div class="card" style="padding:0"><div class="tw">${d.rows.length ? `<table><thead><tr><th>Token</th><th class="r">Opening</th><th class="r">Inflows</th><th class="r">Outflows</th><th class="r">Transfer In</th><th class="r">Transfer Out</th><th class="r">Fees</th><th class="r">Ending Balance</th><th class="r">Variance</th><th class="r">Price</th><th class="r">Market Value</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td><b>${esc(r.asset)}</b></td><td class="r">${qty(r.opening)}</td><td class="r pos">${qty(r.inflows)}</td><td class="r neg">${qty(r.outflows)}</td><td class="r">${qty(r.transferIn)}</td><td class="r">${qty(r.transferOut)}</td><td class="r">${qty(r.fees)}</td>
        <td class="r"><b>${qty(r.ending)}</b></td><td class="r ${r.variance && num(r.variance) !== 0 ? "neg" : "tm"}">${r.variance === null ? "—" : qty(r.variance)}</td>
        <td class="r">${r.price ? price(r.price) : `<span class="warn">not priced</span>`}</td><td class="r">${usd(r.marketValue)}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No transactions in this view.</div>`}</div></div>
    <p class="tm" style="font-size:12px">Opening balance = all transactions before the From date · Variance = ending balance by the formula minus what the ledger holds at the To date (should be 0).</p>`;
}

function rpBalanceSheet(el, d) {
  const line = (name, v, cls = "", indent = 0) => `<div style="display:flex;justify-content:space-between;padding:6px 0 6px ${indent * 16}px;border-bottom:1px solid var(--border)" class="${cls}"><span>${name}</span><span>${v}</span></div>`;
  const head = (h) => `<div class="st-l" style="margin:14px 0 4px">${h}</div>`;
  el.innerHTML = `<div class="grid g2" style="align-items:start"><div class="card">
      ${head("Assets")}<div class="tm" style="font-size:12px">Digital assets (at cost)</div>
      ${d.assets.crypto.map((x) => line(`${esc(x.asset)} <span class="tm">${qty(x.quantity)}</span>`, usd(x.cost), "", 1)).join("") || line("None", usd(0), "tm", 1)}
      ${line("<b>Total digital assets</b>", `<b>${usd(d.assets.cryptoCost)}</b>`)}
      ${line("Cash & cash equivalents", usd(d.assets.cash))}
      ${line("<b>Total Assets</b>", `<b>${usd(d.assets.total)}</b>`)}
      ${d.partial ? `<p class="tm" style="font-size:12px">Equity is only shown for the Full Portfolio.</p>` : `
      ${head("Equity")}
      ${line("Net contributions (money and coins brought in, 1900 Crypto Clearing)", usd(d.equity.contributions))}
      ${line("Retained Earnings / Net Income", usd(d.equity.retained), tone(d.equity.retained))}
      ${line("<b>Total Equity</b>", `<b>${usd(d.equity.total)}</b>`)}
      ${line("Assets = Equity check", d.check.balanced ? `<span class="pos">✓ Balanced</span>` : `<span class="neg">⚠ ${usd(d.check.difference)} diff</span>`)}`}
    </div>
    <div class="card"><h3>Market value (memo)</h3><div class="sub">Not part of the books at cost</div>
      ${d.assets.crypto.map((x) => line(`${esc(x.asset)}`, x.marketValue ? usd(x.marketValue) : `<span class="warn">not priced</span>`)).join("")}
      ${line("<b>Total at market</b>", `<b>${usd(d.memo.marketValue)}</b>`)}
      ${line("Unrealized gain (memo, not in equity)", `<span class="${tone(d.memo.unrealized)}">${usd(d.memo.unrealized)}</span>`)}
      ${d.memo.unpriced.length ? `<p class="warn" style="font-size:12px">Not priced: ${esc(d.memo.unpriced.join(", "))}. Import prices to value them.</p>` : ""}
    </div></div>`;
}

function rpPnl(el, d) {
  const line = (name, v, cls = "") => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>${name}</span><span class="${cls}">${v}</span></div>`;
  const head = (h) => `<div class="st-l" style="margin:14px 0 4px">${h}</div>`;
  el.innerHTML = `<div class="card">
      ${head("Income")}${d.income.map((x) => line(esc(x.name), usd(x.amount))).join("") || `<div class="tm">No income transactions in range</div>`}
      ${line("<b>Total Income</b>", `<b>${usd(d.totalIncome)}</b>`)}
      ${head("Operating Expenses")}${d.expenses.map((x) => line(esc(x.name), usd(x.amount))).join("") || `<div class="tm">No operating expenses in range</div>`}
      ${line("<b>Total Operating Expenses</b>", `<b>${usd(d.totalExpenses)}</b>`)}
      ${line("<b>Operating Income</b>", `<b>${usd(d.operatingIncome)}</b>`, tone(d.operatingIncome))}
      ${head("Other Income")}${line("Realized gains on digital assets", usd(d.otherIncome), "pos")}
      ${head("Other Expenses")}${line("Realized losses on digital assets", usd(d.otherExpenses), "neg")}
      <div style="display:flex;justify-content:space-between;padding:10px 0;font-size:16px"><b>Net Income</b><b class="${tone(d.netIncome)}">${usd(d.netIncome)}</b></div>
      <div class="tm" style="font-size:12px">Operating Income ${usd(d.operatingIncome)} + Realized gains ${usd(d.otherIncome)} − Realized losses ${usd(d.otherExpenses)}</div>
    </div>
    <div class="card"><h3>GL Account Activity (${d.activity.length} categorized txns)</h3><div class="sub">Transactions you assigned a category on the Transactions page</div>
      ${d.activity.length ? `<div class="tw"><table><thead><tr><th>Date</th><th>Account</th><th>Group</th><th>Type</th><th class="r">Amount (token units)</th><th class="r">Value</th></tr></thead><tbody>
        ${d.activity.map((a) => `<tr><td class="mono">${esc(day(a.date))}</td><td>${esc(a.account)}</td><td class="tm">${esc(a.group)}</td><td>${esc(TYPE_NAMES[a.type] || a.type)}</td><td class="r">${qty(a.amount)} ${esc(a.asset)}</td><td class="r">${usd(a.value)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">No categorized transactions in range. Categorize transactions to see them here.</div>`}</div>`;
}

function rpTrial(el, d) {
  el.innerHTML = `<div class="card"><h3>Trial Balance Summary</h3>
    <div class="tw"><table><thead><tr><th>Account</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead><tbody>
    ${d.trial.map((r) => `<tr><td>${esc(r.account)}</td><td class="r">${usd(r.debit)}</td><td class="r">${usd(r.credit)}</td><td class="r">${usd(r.balance)}</td></tr>`).join("")}
    <tr><td><b>TOTAL</b></td><td class="r"><b>${usd(d.totals.debit)}</b></td><td class="r"><b>${usd(d.totals.credit)}</b></td><td class="r">${d.totals.balanced ? `<span class="pos">✓ Balanced</span>` : `<span class="neg">⚠ Not balanced</span>`}</td></tr>
    </tbody></table></div></div>
    <h3 style="margin:18px 0 8px">Ledger — Account-wise Transaction Breakdown</h3>
    ${d.ledger.map((a) => `<div class="card"><div class="card-h"><b>${esc(a.account)}</b><span class="tm">Dr ${usd(a.debit)} · Cr ${usd(a.credit)} · Bal ${usd(a.balance)}</span></div>
      ${a.lines.length ? `<div class="tw"><table><thead><tr><th>Date</th><th>Memo</th><th>Token</th><th>Type</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Running Balance</th></tr></thead><tbody>
      ${a.lines.map((l) => `<tr><td class="mono">${esc(fmtDay(l.date))}</td><td>${esc(l.memo)}<div class="tm" style="font-size:11px">${esc(l.sub)}</div></td><td>${esc(l.token || "")}</td><td>${esc(TYPE_NAMES[l.type] || l.type)}</td>
        <td class="r">${num(l.debit) ? usd(l.debit) : "—"}</td><td class="r">${num(l.credit) ? usd(l.credit) : "—"}</td><td class="r">${usd(l.balance)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="tm">No activity in the period.</div>`}</div>`).join("") || `<div class="card empty">No journal entries yet.</div>`}`;
}

function journalLinesTable(entries, expandable) {
  return `<table><thead><tr><th>Date</th><th>Ref</th><th>Type</th><th>Memo / GL Account</th><th class="r">Amount (token units)</th><th class="r">Debit (Dr)</th><th class="r">Credit (Cr)</th></tr></thead><tbody>
    ${entries.map((e) => `<tr style="background:var(--card-2)"><td class="mono">${esc(fmtDay(e.date))}</td><td class="mono" title="${esc(e.ref || e.id)}">${esc(short(e.ref || "", 5)) || "—"}</td><td><span class="chip">${esc(TYPE_NAMES[e.kind] || e.kind)}</span></td><td><b>${esc(e.memo)}</b></td><td></td><td class="r">${usd(e.debit)}</td><td class="r">${usd(e.credit)}</td></tr>
      ${e.lines.map((l) => `<tr><td></td><td></td><td class="tm">${isDr(l) ? "DR" : "CR"}</td><td style="padding-left:${isDr(l) ? 18 : 36}px">${esc(l.account)}${l.memo ? `<span class="tm"> · ${esc(l.memo)}</span>` : ""}</td>
        <td class="r">${l.quantity ? `${qty(l.quantity)} ${esc(l.asset)}` : ""}</td><td class="r">${num(l.debit) ? usd(l.debit) : ""}</td><td class="r">${num(l.credit) ? usd(l.credit) : ""}</td></tr>`).join("")}`).join("")}
    </tbody></table>`;
}
function rpJournal(el, d) {
  el.innerHTML = `<div class="card" style="padding:0"><div class="tw">${d.entries.length ? journalLinesTable(d.entries) : `<div class="empty">No journal entries in range.</div>`}</div>
    ${d.entries.length ? `<div style="display:flex;justify-content:flex-end;gap:18px;padding:10px 16px"><b>TOTALS</b><span>Dr: ${usd(d.totals.debit)}</span><span>Cr: ${usd(d.totals.credit)}</span>${d.totals.balanced ? `<span class="pos">✓</span>` : `<span class="neg">⚠</span>`}</div>` : ""}</div>`;
}

function rpCategories(el, d, ct) {
  const R = S.rep;
  const groups = R.catBy === "category" ? d.byCategory : d.byContact;
  const sel = groups.find((g) => g.key === R.catSel);
  el.innerHTML = `<div class="tiles">
      ${tileHtml("Categorized Transactions", d.tiles.categorized, "Transactions with a GL category assigned")}
      ${tileHtml("Categories Used", d.tiles.categories, "Distinct GL categories")}
      ${tileHtml("Contacts Used", d.tiles.contacts, "Distinct contacts")}
      ${tileHtml("Categorized Value", usd(d.tiles.value), "Gross transaction value")}</div>
    <div class="tabs"><button class="tab ${R.catBy === "category" ? "act" : ""}" data-cb="category">By Category (${d.byCategory.length})</button><button class="tab ${R.catBy === "contact" ? "act" : ""}" data-cb="contact">By Contact (${d.byContact.length})</button></div>
    <div class="grid g2" style="align-items:start">
      <div class="card"><h3>${R.catBy === "category" ? "Categories" : "Contacts"}</h3><div class="sub">Click a row to see its transactions</div>
        ${groups.length ? `<table><thead><tr><th>${R.catBy === "category" ? "Category" : "Contact"}</th><th class="r">Transactions</th><th class="r">Value</th></tr></thead><tbody>
          ${groups.map((g) => `<tr class="clk ${g.key === R.catSel ? "sel" : ""}" data-g="${esc(g.key)}"><td>${esc(g.name)}</td><td class="r">${g.transactions}</td><td class="r">${usd(g.value)}</td></tr>`).join("")}</tbody></table>`
          : `<div class="empty">No categorized transactions yet. Categorize them on the Transactions page.</div>`}</div>
      <div class="card"><h3>Details</h3>${sel ? `<div class="sub">${esc(sel.name)} · ${plural(sel.transactions, "transaction")}</div>
        <table><thead><tr><th>Date</th><th>Type</th><th>Wallet</th><th class="r">Amount</th><th class="r">Value</th></tr></thead><tbody>
        ${sel.rows.map((r) => `<tr><td class="mono">${esc(day(r.date))}</td><td>${esc(TYPE_NAMES[r.type] || r.type)}</td><td>${esc(r.wallet)}</td><td class="r">${r.received ? `+${qty(r.received.amount)} ${esc(r.received.asset)}` : r.sent ? `−${qty(r.sent.amount)} ${esc(r.sent.asset)}` : ""}</td><td class="r">${usd(r.value)}</td></tr>`).join("")}</tbody></table>`
        : `<div class="empty">No group selected. Choose a ${R.catBy} on the left to see every transaction assigned to it.</div>`}</div></div>`;
  el.querySelectorAll("[data-cb]").forEach((b) => (b.onclick = () => ((R.catBy = b.dataset.cb), (R.catSel = null), renderReports(ct))));
  el.querySelectorAll("[data-g]").forEach((tr) => (tr.onclick = () => ((R.catSel = tr.dataset.g), rpCategories(el, d, ct))));
}

const amt = (a) => (a ? `${qty(a.amount)} ${esc(a.asset)}` : `<span class="tm">—</span>`);
const dash = (v) => (v === null || v === undefined || v === "" ? `<span class="tm">—</span>` : v);
function rpData(el, d, ct) {
  const R = S.rep;
  const t = d.tiles;
  const raw = R.dataView !== "processed";
  const subTabs = `<div class="tabs"><button class="tab ${raw ? "act" : ""}" data-dv="raw">📥 Raw Data</button><button class="tab ${raw ? "" : "act"}" data-dv="processed">⚙️ Processed Data</button></div>`;
  const rawHtml = () => `<div class="tiles">
      ${tileHtml("Transactions", t.transactions.toLocaleString(), "Saved records in this view")}
      ${tileHtml("Wallets", t.wallets, "Wallets these came from")}
      ${tileHtml("Sources", t.sources.length, esc(t.sources.map((x) => `${x.source}: ${x.count}`).join(" · ")) || "—")}
      ${tileHtml("Import batches", t.batches, "Separate imports")}</div>
    <div class="card tm" style="padding:10px 16px">Every field below is exactly what was imported from the blockchain or CSV, or typed in. Nothing is classified, priced or matched here.</div>
    <div class="card" style="padding:0"><div class="tw">${d.rows.length ? `<table><thead><tr><th>Date &amp; time (UTC)</th><th>Wallet</th><th>Source</th><th>Transaction hash</th><th>Description</th><th class="r">Sent</th><th class="r">Received</th><th class="r">Fee</th><th class="r">Value as imported</th><th>Label</th><th>Added</th></tr></thead><tbody>
      ${d.rows.map((x) => `<tr><td class="mono">${esc(x.date.replace("T", " ").replace(/\.\d+Z$|Z$/, ""))}</td><td>${esc(x.wallet)}</td><td>${esc(x.source)}</td>
        <td class="mono" title="${esc(x.txHash || "")}">${x.txHash ? esc(short(x.txHash, 8)) : dash()}</td><td>${dash(x.description && esc(x.description))}</td>
        <td class="r neg">${amt(x.sent)}</td><td class="r pos">${amt(x.received)}</td><td class="r">${amt(x.fee)}</td><td class="r">${x.value ? usd(x.value) : dash()}</td>
        <td>${dash(x.label && esc(x.label))}</td><td class="mono tm">${esc(day(x.addedAt))}${x.editedAt ? `<div style="font-size:11px">edited ${esc(day(x.editedAt))}</div>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No transactions in this view.</div>`}</div></div>`;
  const procHtml = () => `<div class="tiles">
      ${tileHtml("Transactions", t.transactions.toLocaleString(), `${t.uncategorized} not categorized`)}
      ${tileHtml("Total Value", usd(t.value), t.priceNeeded ? `<span class="warn">${t.priceNeeded} need a price</span>` : "All priced")}
      ${tileHtml("Cost Basis Sold", usd(t.costBasis), "Of the disposals in this view")}
      ${tileHtml("Realized Gain / Loss", usd(t.gain), t.review ? `<span class="warn">${t.review} need review</span>` : "Nothing to review", tone(t.gain))}</div>
    <div class="card" style="padding:0"><div class="tw">${d.rows.length ? `<table><thead><tr><th>Date</th><th>Wallet</th><th>Type</th><th>Category</th><th>Contact</th><th class="r">Sent</th><th class="r">Received</th><th class="r">Fee</th><th class="r">Price</th><th class="r">Value</th><th class="r">Cost Basis</th><th class="r">Gain / Loss</th><th class="r">Running Balance</th><th>Warnings</th></tr></thead><tbody>
      ${d.rows.map((x) => `<tr><td class="mono">${esc(day(x.date))}</td><td>${esc(x.wallet)}</td><td><span class="chip">${esc(TYPE_NAMES[x.type] || x.type)}</span></td>
        <td>${x.category ? esc(x.category) : `<span class="warn" style="white-space:nowrap">Not categorized</span>`}</td><td>${dash(x.contact && esc(x.contact))}</td>
        <td class="r neg">${amt(x.sent)}</td><td class="r pos">${amt(x.received)}</td><td class="r">${amt(x.fee)}${x.feeValue ? `<div class="tm" style="font-size:11px">${usd(x.feeValue)}</div>` : ""}</td>
        <td class="r">${x.price ? price(x.price) : x.status.priceNeeded ? `<span class="warn">not priced</span>` : dash()}</td><td class="r">${x.value ? usd(x.value) : dash()}</td>
        <td class="r">${x.costBasis ? usd(x.costBasis) : dash()}</td><td class="r ${x.gain ? tone(x.gain) : ""}">${x.gain ? usd(x.gain) : dash()}${x.term ? `<div class="tm" style="font-size:11px">${esc(x.term)} term</div>` : ""}</td>
        <td class="r">${x.runningBalance ? `${qty(x.runningBalance)} ${esc(x.balanceAsset || "")}` : dash()}</td>
        <td>${x.warnings.length ? `<span class="warn" style="font-size:12px">⚠ ${esc(x.warnings.join(" · "))}</span>` : `<span class="pos">✓</span>`}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No transactions in this view.</div>`}</div></div>
    <p class="tm" style="font-size:12px">Type, transfer matching, price, value, cost basis and gain or loss are worked out by the app from the raw data, your prices, categories and the cost basis method in Settings.</p>`;
  el.innerHTML = subTabs + (raw ? rawHtml() : procHtml());
  el.querySelectorAll("[data-dv]").forEach((b) => (b.onclick = () => ((R.dataView = b.dataset.dv), renderReports(ct))));
}

// ---------- Tax Engine ----------
S.tax = { method: null, year: null, tab: "summary" };
async function renderTax(ct) {
  const T = S.tax;
  const d = await api("GET", `/api/tax?${qs({ method: T.method || "", year: T.year || "" })}`);
  T.method = d.method;
  T.year = d.year;
  const t = d.tiles;
  const tabs = [["summary", "Summary"], ["disposals", "Disposals"], ["lots", "Open Lots"], ["wash", "Wash Sales (info)"]];
  ct.innerHTML = `<div class="ph"><div><h2>Tax Engine</h2><div class="sub">Method: ${esc(d.method)} · Jurisdiction: ${esc(d.jurisdiction)} · Year: ${d.year}</div></div>
    <div class="acts" style="align-items:center">${["FIFO", "LIFO", "HIFO"].map((m) => `<button class="bt bt-g ${m === d.method ? "on" : ""}" data-m="${m}">${m}</button>`).join("")}
      <select id="tx-year" style="width:auto">${d.years.map((y) => `<option ${y === d.year ? "selected" : ""}>${y}</option>`).join("")}</select></div></div>
    <div class="tiles">${tileHtml("Short-Term Gains", usd(t.shortTermGains), "Held one year or less", "pos")}${tileHtml("Short-Term Losses", usd(t.shortTermLosses), "Held one year or less", "neg")}
      ${tileHtml("Long-Term Gains", usd(t.longTermGains), "Held more than one year", "pos")}${tileHtml("Long-Term Losses", usd(t.longTermLosses), "Held more than one year", "neg")}</div>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${T.tab === k ? "act" : ""}" data-tt="${k}">${n}</button>`).join("")}</div>
    <div id="tax-body"></div>`;
  ct.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => ((T.method = b.dataset.m), renderTax(ct))));
  $("#tx-year").onchange = (e) => ((T.year = Number(e.target.value)), renderTax(ct));
  ct.querySelectorAll("[data-tt]").forEach((b) => (b.onclick = () => ((T.tab = b.dataset.tt), renderTax(ct))));
  const body = $("#tax-body");
  const dl = (kind, label) => `<a class="bt bt-g bt-sm" href="/api/tax?${qs({ method: d.method, year: d.year, csv: kind })}">⬇ ${label}</a>`;
  const s = d.summary;
  if (T.tab === "summary") {
    const max = Math.max(1, ...s.months.map((m) => Math.abs(num(m.gain))));
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    body.innerHTML = `<div class="grid g2" style="align-items:start"><div class="card"><h3>Capital Gains Summary — ${d.year}</h3>
        <div class="status-list"><div><span>Total Proceeds</span><span>${usd(s.proceeds)}</span></div><div><span>Total Cost Basis</span><span>${usd(s.costBasis)}</span></div>
        <div><span>Short-term net</span><span class="${tone(s.shortTerm)}">${usd(s.shortTerm)}</span></div><div><span>Long-term net</span><span class="${tone(s.longTerm)}">${usd(s.longTerm)}</span></div>
        <div><b>Net Realized P&L</b><b class="${tone(s.net)}">${usd(s.net)}</b></div></div>
        ${s.missingBasis ? `<p class="warn" style="font-size:12px">⚠ ${plural(s.missingBasis, "disposal")} had no cost basis (zero assumed). See To review on Transactions.</p>` : ""}
        <p class="tm" style="font-size:12px">Changing the method here is a what-if view; the method used everywhere else is set in Settings.</p></div>
      <div class="card"><h3>Disposals by Month</h3><div class="sub">Net gain or loss per month</div>
        ${s.months.map((m) => `<div style="display:grid;grid-template-columns:40px 1fr 110px;gap:8px;align-items:center;margin:5px 0"><span class="tm">${MON[m.month - 1]}</span>
          <div class="bar" style="margin:0"><i style="width:${(Math.abs(num(m.gain)) / max) * 100}%;background:${num(m.gain) < 0 ? "var(--red)" : "var(--grn)"}"></i></div>
          <span class="r ${tone(m.gain)}" style="text-align:right;font-size:12.5px">${m.disposals ? usd(m.gain) : "—"}</span></div>`).join("")}</div></div>`;
  } else if (T.tab === "disposals") {
    body.innerHTML = `<div class="card" style="padding:0"><div class="card-h" style="padding:12px 16px 0"><span class="tm">${plural(d.disposals.length, "disposal")} in ${d.year} · Form 8949-style</span>${dl("disposals", "Disposals CSV")}</div><div class="tw">
      ${d.disposals.length ? `<table><thead><tr><th>Date</th><th>Asset</th><th>Wallet</th><th class="r">Qty</th><th class="r">Proceeds</th><th class="r">Cost</th><th class="r">Gain/Loss</th><th>Acquired</th><th class="r">Hold (days)</th><th>Term</th></tr></thead><tbody>
      ${d.disposals.map((x) => `<tr><td class="mono">${esc(day(x.date))}</td><td><b>${esc(x.asset)}</b></td><td>${esc(x.wallet)}</td><td class="r">${qty(x.quantity)}</td><td class="r">${usd(x.proceeds)}</td><td class="r">${usd(x.costBasis)}${x.missingBasis ? ` <span class="chip red">no basis</span>` : ""}</td>
        <td class="r ${tone(x.gain)}">${usd(x.gain)}</td><td class="mono">${esc(day(x.acquired))}</td><td class="r">${x.holdDays}</td><td><span class="chip ${x.term === "long" ? "grn" : ""}">${x.term === "long" ? "Long" : "Short"}</span></td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No disposals in ${d.year}.</div>`}</div></div>`;
  } else if (T.tab === "lots") {
    body.innerHTML = `<div class="card" style="padding:0"><div class="card-h" style="padding:12px 16px 0"><span class="tm">${plural(d.openLots.length, "open lot")} today, valued at the latest recorded price</span>${dl("lots", "Open Lots CSV")}</div><div class="tw">
      ${d.openLots.length ? `<table><thead><tr><th>Acquired</th><th>Asset</th><th>Wallet</th><th class="r">Remaining</th><th class="r">Cost/Unit</th><th class="r">Cost Basis</th><th class="r">Mkt Value</th><th class="r">Unrealized</th><th>Type</th></tr></thead><tbody>
      ${d.openLots.map((l) => `<tr><td class="mono">${esc(day(l.acquired))}</td><td><b>${esc(l.asset)}</b></td><td>${esc(l.wallet)}</td><td class="r">${qty(l.remaining)}</td><td class="r">${price(l.costPerUnit)}</td><td class="r">${usd(l.costBasis)}</td>
        <td class="r">${l.marketValue ? usd(l.marketValue) : `<span class="warn">not priced</span>`}</td><td class="r ${tone(l.unrealized)}">${usd(l.unrealized)}</td><td class="tm">${esc(TYPE_NAMES[l.type] || l.type || "")}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No open lots.</div>`}</div></div>`;
  } else {
    body.innerHTML = `<div class="card"><h3>Wash Sales (information only)</h3><div class="sub">Losses in ${d.year} where the same asset was also acquired within 30 days before or after. US wash-sale rules apply to stocks and securities; check with your tax adviser how they apply to your crypto.</div>
      ${d.washSales.length ? `<table><thead><tr><th>Loss date</th><th>Asset</th><th class="r">Qty</th><th class="r">Loss</th><th>Acquired within 30 days</th></tr></thead><tbody>
      ${d.washSales.map((w) => `<tr><td class="mono">${esc(day(w.date))}</td><td><b>${esc(w.asset)}</b></td><td class="r">${qty(w.quantity)}</td><td class="r neg">${usd(w.loss)}</td><td>${w.repurchases.map((r) => `${esc(day(r.date))}: ${qty(r.quantity)}`).join("<br>")}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No losses with a repurchase within 30 days in ${d.year}.</div>`}</div>`;
  }
}

// ---------- Journal Entries ----------
S.jr = { tab: "date", open: new Set() };
async function renderJournal(ct) {
  const d = await api("GET", "/api/journal");
  const J = S.jr;
  ct.innerHTML = `<div class="ph"><div><h2>Journal Entries (Double-Entry)</h2>
      <div class="sub">${plural(d.count, "entry").replace("entrys", "entries")} · Debits: ${usd(d.debit)} · Credits: ${usd(d.credit)} · ${plural(d.accounts, "GL account")}
      <span class="chip ${d.balanced ? "grn" : "red"}" style="margin-left:6px">${d.balanced ? "BALANCED" : `${d.unbalanced} UNBALANCED`}</span></div></div>
      <div class="acts"><a class="bt bt-g" href="/api/reports/journal?format=csv">⬇ Export CSV</a></div></div>
    <div class="tabs"><button class="tab ${J.tab === "date" ? "act" : ""}" data-jt="date">📅 By Date (Chronological)</button><button class="tab ${J.tab === "account" ? "act" : ""}" data-jt="account">📒 By GL Account</button></div>
    <div id="jr-body"></div>`;
  ct.querySelectorAll("[data-jt]").forEach((b) => (b.onclick = () => ((J.tab = b.dataset.jt), renderJournal(ct))));
  const body = $("#jr-body");
  if (!d.count) return void (body.innerHTML = `<div class="card empty">No journal entries yet. Add or import transactions first.</div>`);
  if (J.tab === "date") {
    const draw = () => {
      body.innerHTML = `<div class="card" style="padding:0"><div class="tw"><table><thead><tr><th>Date</th><th>Type</th><th>Memo</th><th class="r">Lines</th><th class="r">Debits</th><th class="r">Credits</th><th></th></tr></thead><tbody>
        ${d.entries.map((e) => `<tr class="clk" data-e="${esc(e.id)}"><td class="mono">${esc(fmtDay(e.date))}</td><td><span class="chip">${esc(TYPE_NAMES[e.kind] || e.kind)}</span></td><td>${esc(e.memo)}</td><td class="r">${plural(e.lines.length, "line")}</td><td class="r">${usd(e.debit)}</td><td class="r">${usd(e.credit)}</td><td>${J.open.has(e.id) ? "▲" : "▼"}</td></tr>
          ${J.open.has(e.id) ? e.lines.map((l) => `<tr><td></td><td class="tm">${isDr(l) ? "DR" : "CR"}</td><td style="padding-left:${isDr(l) ? 18 : 36}px">${esc(l.account)}${l.memo ? `<span class="tm"> · ${esc(l.memo)}</span>` : ""}</td><td class="r tm">${l.quantity ? `${qty(l.quantity)} ${esc(l.asset)}` : ""}</td><td class="r">${num(l.debit) ? usd(l.debit) : ""}</td><td class="r">${num(l.credit) ? usd(l.credit) : ""}</td><td></td></tr>`).join("") : ""}`).join("")}
        </tbody></table></div></div>`;
      body.querySelectorAll("[data-e]").forEach((tr) => (tr.onclick = () => (J.open.has(tr.dataset.e) ? J.open.delete(tr.dataset.e) : J.open.add(tr.dataset.e), draw())));
    };
    draw();
  } else {
    body.innerHTML = d.byAccount.map((a) => `<div class="card"><div class="card-h"><b>${esc(a.account)}</b><span class="tm">Dr ${usd(a.debit)} · Cr ${usd(a.credit)} · Bal ${usd(a.balance)}</span></div>
      <div class="tw"><table><thead><tr><th>Date</th><th>Memo</th><th>Sub-account</th><th class="r">Quantity</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead><tbody>
      ${a.lines.map((l) => `<tr><td class="mono">${esc(fmtDay(l.date))}</td><td>${esc(l.memo)}</td><td class="tm">${esc(l.sub)}</td><td class="r">${l.quantity ? `${qty(l.quantity)} ${esc(l.asset)}` : ""}</td><td class="r">${num(l.debit) ? usd(l.debit) : ""}</td><td class="r">${num(l.credit) ? usd(l.credit) : ""}</td></tr>`).join("")}
      </tbody></table></div></div>`).join("");
  }
}


// ---------- Reconciliation ----------
S.rc = { cutoff: "" };
const STATUS_CHIP = { MATCHED: ["grn", "Matched"], DIFFERENCE: ["yel", "Difference"], LEDGER_SHORTFALL: ["red", "Ledger shortfall"] };
async function renderReconciliation(ct) {
  const [d, bal] = await Promise.all([api("GET", "/api/recon"), api("GET", "/api/wallets/balances")]);
  const run = d.run;
  const st = d.status;
  const stateLine =
    st.state === "not_run" ? `<span class="tm">Not run yet.</span>`
    : st.state === "stale" ? `<span class="warn">⚠ Out of date: transactions or recorded balances changed since the last run (${esc(dt(st.at))} UTC). Run it again.</span>`
    : `<span class="${st.open ? "neg" : "pos"}">${st.open ? `${st.open} of ${st.total} not matched` : `✓ All ${st.total} matched`}</span> <span class="tm">· run ${esc(dt(st.at))} UTC${run.cutoff ? ` · as of ${esc(run.cutoff)}` : ""}</span>`;
  ct.innerHTML = `<div class="ph"><div><h2>Reconciliation Engine</h2>
      <div class="sub">The books against balances you have recorded from a real source: a custodian or exchange statement, a block explorer or a node. Tolerance ${esc(d.tolerance)} units (Settings).</div></div>
      <div class="acts" style="align-items:center"><label style="margin:0">As of</label><input type="date" id="rc-cut" value="${esc(S.rc.cutoff)}" style="width:auto" title="Leave empty to use every balance's latest date" />
      <button class="bt bt-g" id="rc-add">+ Record External Balance</button><button class="bt" id="rc-run">⟳ Run Reconciliation</button></div></div>
    <div class="card"><h3>Results</h3><div class="sub">${stateLine}</div>
      ${run && run.results.length ? `<div class="tw"><table><thead><tr><th>Asset</th><th>Wallet</th><th>As of</th><th class="r">Internal (books)</th><th class="r">External</th><th class="r">Diff</th><th class="r">%</th><th>Source</th><th>Status</th><th>Severity</th></tr></thead><tbody>
        ${run.results.map((r) => `<tr><td><b>${esc(r.asset)}</b></td><td>${esc(r.wallet || "All wallets")}</td><td class="mono">${esc(r.asOf)}</td><td class="r">${qty(r.internal)}</td><td class="r">${qty(r.external)}</td>
          <td class="r ${num(r.diff) ? "neg" : "tm"}">${qty(r.diff)}</td><td class="r">${r.pct === null ? "—" : num(r.pct).toFixed(2) + "%"}</td><td>${esc(r.source)}${r.evidence ? `<div class="tm" style="font-size:11px">${esc(r.evidence)}</div>` : ""}</td>
          <td><span class="chip ${STATUS_CHIP[r.status][0]}">${STATUS_CHIP[r.status][1]}</span></td><td class="tm">${esc(r.severity)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">${d.balances.length ? "Run reconciliation to compare." : "Record an external balance (from a statement, explorer or node query), then run reconciliation."}</div>`}</div>
    <div class="card"><h3>By asset: recorded external balances</h3><div class="sub">${plural(d.balances.length, "recorded balance")} · the latest per asset and wallet is used</div>
      ${d.balances.length ? `<div class="tw"><table><thead><tr><th>Asset</th><th>Wallet</th><th class="r">Quantity</th><th>As of</th><th>Source</th><th>Evidence</th><th>Recorded</th><th></th></tr></thead><tbody>
        ${d.balances.map((b) => `<tr><td><b>${esc(b.asset)}</b></td><td>${esc(b.wallet || "All wallets")}</td><td class="r">${qty(b.quantity)}</td><td class="mono">${esc(b.asOf)}</td><td>${esc(b.source)}</td><td class="tm">${esc(b.evidence)}</td><td class="mono tm">${esc(dt(b.recordedAt))}</td>
          <td><button class="bt bt-g bt-sm" data-rm="${esc(b.id)}" title="Remove">✕</button></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">None recorded yet.</div>`}</div>
    <div class="card"><div class="card-h"><div><h3>By wallet & token: API balances</h3><div class="sub">The latest balance read from each network's public API, against the books at the moment it was read. Wallets need an address (Wallet/Bank Connection).</div></div>
      <button class="bt bt-g bt-sm" id="rc-sync">⟳ Refresh balances</button></div>
      ${bal.rows.length ? `<div class="tw"><table><thead><tr><th>Wallet</th><th>Asset</th><th class="r">Books</th><th class="r">API</th><th class="r">Diff</th><th>Read</th><th>Source</th><th>Status</th></tr></thead><tbody>
        ${bal.rows.map((r) => `<tr><td>${esc(r.wallet)}</td><td><b>${esc(r.asset)}</b></td><td class="r">${qty(r.books)}</td><td class="r">${qty(r.api)}</td><td class="r ${num(r.diff) ? "neg" : "tm"}">${qty(r.diff)}</td>
          <td class="mono tm">${r.at ? esc(dt(r.at)) : "—"}</td><td class="tm">${esc(r.source || "")}</td><td>${r.status === "NOT_READ" ? `<span class="chip">Not read</span>` : `<span class="chip ${STATUS_CHIP[r.status][0]}">${STATUS_CHIP[r.status][1]}</span>`}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">No balances read yet. ${S.state.wallets.some((w) => bal.readable[w.id]?.ok) ? "Press Refresh balances." : "Add a public address to a Bitcoin, Stellar or EVM wallet first."}</div>`}</div>`;
  $("#rc-sync").onclick = () => refreshBalances($("#rc-sync"));
  $("#rc-cut").onchange = (e) => (S.rc.cutoff = e.target.value);
  $("#rc-run").onclick = async () => {
    try {
      const r = await api("POST", "/api/recon/run", { cutoff: S.rc.cutoff || null });
      toast(`Reconciliation run: ${plural(r.results.length, "balance")} compared`);
      refresh();
    } catch (e) { toast(e.message); }
  };
  $("#rc-add").onclick = () => {
    modal("Record External Balance", `<div class="row2"><div><label>Asset</label><input name="asset" required list="rc-assets" placeholder="BTC" /><datalist id="rc-assets">${d.assets.map((a) => `<option>${esc(a)}</option>`).join("")}</datalist></div>
      <div><label>Wallet</label><select name="wallet"><option value="">All wallets</option>${S.state.wallets.map((w) => `<option>${esc(w.name)}</option>`).join("")}</select></div></div>
      <div class="row2"><div><label>Quantity</label><input name="quantity" required inputmode="decimal" placeholder="0.00" /></div><div><label>As of (end of day, UTC)</label><input name="asOf" type="date" required value="${new Date().toISOString().slice(0, 10)}" /></div></div>
      <label>Source</label><select name="source">${d.sources.map((x) => `<option>${esc(x)}</option>`).join("")}</select>
      <label>Evidence</label><input name="evidence" placeholder="e.g. statement no., explorer link, file name" />`, {
      okText: "Record",
      onOk: async (f) => {
        const v = Object.fromEntries(f);
        await api("POST", "/api/recon/balances", { ...v, quantity: v.quantity.replace(/,/g, "") });
        toast("Balance recorded");
        refresh();
      },
    });
  };
  ct.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => modal("Remove recorded balance?", "<p>The removal is written to the audit trail.</p>", { okText: "Remove", danger: true, onOk: async () => (await api("DELETE", `/api/recon/balances/${b.dataset.rm}`), refresh()) })));
}

// ---------- Prices ----------
S.pr = { asset: null };
const PRICE_SOURCES = { coinbase: ["Coinbase (no key)", "Coinbase Exchange"], coinmarketcap: ["CoinMarketCap (key)", "CoinMarketCap"], defillama: ["DefiLlama (no key)", "DefiLlama"] };
function sparkline(points) {
  if (points.length < 2) return "";
  const xs = points.map((p) => new Date(p.date).getTime());
  const ys = points.map((p) => num(p.price));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 600, H = 120;
  const pts = points.map((p, i) => `${((xs[i] - x0) / (x1 - x0 || 1)) * (W - 8) + 4},${H - 4 - ((ys[i] - y0) / (y1 - y0 || 1)) * (H - 8)}`).join(" ");
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:120px"><polyline points="${pts}" fill="none" stroke="var(--pink)" stroke-width="2" /></svg>`;
}
async function renderPrices(ct) {
  const d = await api("GET", "/api/prices");
  if (!S.pr.asset || !d.tokens.some((t) => t.asset === S.pr.asset)) S.pr.asset = d.tokens[0]?.asset ?? null;
  const sel = d.tokens.find((t) => t.asset === S.pr.asset);
  const hist = d.rows.filter((r) => r.asset === S.pr.asset).sort((a, b) => a.date.localeCompare(b.date));
  const badge = (t) => (t.status === "ok" ? `<span class="chip grn">recorded</span>` : t.status === "stale" ? `<span class="chip yel">stale · ${t.ageDays} days</span>` : `<span class="chip red">no price</span>`);
  ct.innerHTML = `<div class="ph"><div><h2>Prices</h2><div class="sub">Recorded prices with source and date · ${plural(d.tokens.length, "token")} · ${plural(d.rows.length, "recorded price")} · base currency ${esc(d.base)}</div></div>
      <div class="acts" style="align-items:center"><select id="pr-src" style="width:auto" title="Where Get prices fetches from">
        ${Object.entries(PRICE_SOURCES).map(([k, [label]]) => `<option value="${k}" ${k === (S.state.settings.priceSource || "coinbase") ? "selected" : ""}>${label}</option>`).join("")}</select>
      <button class="bt bt-g" id="pr-get" title="Fetch daily prices for every day a transaction needs a price, plus yesterday's price for what you hold">⟳ Get prices</button><a class="bt bt-g" href="/api/prices/missing.csv">⬇ Missing prices CSV</a><button class="bt bt-g" id="pr-imp">⬆ Import CSV Prices</button><button class="bt" id="pr-add">+ Record Price</button></div></div>
    <div class="card" style="padding:10px 16px"><span class="tm">Source:</span> prices you record or import (Asset, Date, Price). A transaction uses the price of its own UTC day, or up to ${d.matchDays} day${d.matchDays === 1 ? "" : "s"} before (Settings). <b>⟳ Get prices</b> fills missing days from the source you pick: Coinbase Exchange daily closes (no key), CoinMarketCap daily quotes (free key; about the last 12 months on the free plan) or DefiLlama end-of-day prices (no key; good for small tokens, found by their contract address). Only when you press it.</div>
    ${d.tokens.length ? `<div class="tiles">${d.tokens.map((t) => `<div class="tile clk" data-a="${esc(t.asset)}" style="cursor:pointer;${t.asset === S.pr.asset ? "border-color:var(--pink)" : ""}">
        <div style="display:flex;justify-content:space-between"><b>${esc(t.asset)}</b>${badge(t)}</div>
        <div class="st-v" style="font-size:18px">${t.price ? price(t.price) : "—"}</div>
        <div class="st-s">${t.date ? `as of ${esc(t.date)}` : "no recorded price"}${t.needed ? ` · <span class="warn">${t.needed} txn${t.needed === 1 ? "" : "s"} need a price</span>` : ""}</div></div>`).join("")}</div>` : ""}
    ${sel ? `<div class="card"><h3>${esc(sel.asset)} Price History</h3><div class="sub">${plural(hist.length, "recorded price")}</div>
      ${hist.length ? sparkline(hist) : `<div class="tm">No recorded prices for this token. Its value can't be shown until you record or import one.</div>`}</div>` : ""}
    <div class="card"><h3>Recorded Prices</h3><div class="sub">The latest per token is used for current valuations; each transaction uses the price of its own day</div>
      ${d.rows.length ? `<div class="tw"><table><thead><tr><th>Date</th><th>Asset</th><th class="r">Price</th><th>Source</th><th></th></tr></thead><tbody>
        ${d.rows.map((r) => `<tr><td class="mono">${esc(r.date)}</td><td><b>${esc(r.asset)}</b></td><td class="r">${price(r.price)}</td><td class="tm">${esc(r.source)}</td>
          <td style="white-space:nowrap"><button class="bt bt-g bt-sm" data-ed="${esc(r.asset)}|${esc(r.date)}">✎</button><button class="bt bt-g bt-sm" data-rm="${esc(r.asset)}|${esc(r.date)}">✕</button></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty"><h3>💰 No recorded prices yet</h3><p>Add prices for specific dates, useful for period-end valuations and audit prices. Record the source for each.</p></div>`}</div>`;
  ct.querySelectorAll("[data-a]").forEach((t) => (t.onclick = () => ((S.pr.asset = t.dataset.a), renderPrices(ct))));
  $("#pr-imp").onclick = importPricesCsv;
  $("#pr-src").onchange = async (e) => {
    try {
      await api("PUT", "/api/settings", { ...S.state.settings, priceSource: e.target.value });
      S.state.settings.priceSource = e.target.value;
      if (e.target.value === "coinmarketcap" && !(await api("GET", "/api/keys")).coinmarketcap.set) askKey("coinmarketcap");
    } catch (err) { toast(err.message); }
  };
  $("#pr-get").onclick = async () => {
    const b = $("#pr-get");
    const source = $("#pr-src").value;
    if (source === "coinmarketcap" && !(await api("GET", "/api/keys")).coinmarketcap.set) return askKey("coinmarketcap", () => $("#pr-get")?.click());
    b.disabled = true;
    b.textContent = "Fetching…";
    try {
      const r = await api("POST", "/api/prices/fetch", { source });
      await refresh(); // first: refreshing the page closes any open window
      const missing = r.results.flatMap((x) => x.missing.map((m) => `${x.asset} ${m.day}: ${m.why}`));
      if (!r.asked) toast("Nothing to fetch: every needed day already has a price");
      else if (missing.length)
        modal(`Recorded ${plural(r.recorded, "price")}`, `<p>${missing.length} of ${r.asked} days could not be fetched. Record those by hand or import a CSV.</p>
          <div class="err-box">${missing.slice(0, 40).map(esc).join("\n")}${missing.length > 40 ? `\n…and ${missing.length - 40} more` : ""}</div>`, { cancelText: "Close" });
      else toast(`Recorded ${plural(r.recorded, "price")} from ${PRICE_SOURCES[r.source][1]}`);
    } catch (e) {
      toast(e.message);
      b.disabled = false;
      b.textContent = "⟳ Get prices";
    }
  };
  const form = (r) => modal(r ? "Edit Price" : "Record Price", `<div class="row2"><div><label>Asset</label><input name="asset" required value="${esc(r?.asset || S.pr.asset || "")}" ${r ? "readonly" : ""} /></div>
      <div><label>Date</label><input name="date" type="date" required value="${esc(r?.date || new Date().toISOString().slice(0, 10))}" ${r ? "readonly" : ""} /></div></div>
      <label>Price in ${esc(d.base)} (one unit)</label><input name="price" required inputmode="decimal" value="${esc(r?.price)}" />
      <label>Source</label><input name="source" required value="${esc(r?.source || "")}" placeholder="e.g. CoinMarketCap daily close, exchange statement" />`, {
    okText: "Save",
    onOk: async (f) => {
      const v = Object.fromEntries(f);
      await api("POST", "/api/prices", { ...v, price: v.price.replace(/,/g, "") });
      toast("Price saved");
      refresh();
    },
  });
  $("#pr-add").onclick = () => form();
  ct.querySelectorAll("[data-ed]").forEach((b) => (b.onclick = () => { const [a, dd] = b.dataset.ed.split("|"); form(d.rows.find((r) => r.asset === a && r.date === dd)); }));
  ct.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => {
    const [a, dd] = b.dataset.rm.split("|");
    modal("Remove price?", `<p>Remove the ${esc(a)} price on ${esc(dd)}?</p>`, { okText: "Remove", danger: true, onOk: async () => (await api("DELETE", `/api/prices?${qs({ asset: a, date: dd })}`), refresh()) });
  }));
}

// ---------- EVM history ----------
const ETHERSCAN_HELP = `<p>Reading a wallet's full history uses Etherscan's API. It needs a free key:</p>
  <ol><li>Open <a href="https://etherscan.io/register" target="_blank" rel="noopener">etherscan.io/register</a> and make a free account (or sign in).</li>
  <li>Go to <a href="https://etherscan.io/apidashboard" target="_blank" rel="noopener">API Dashboard</a> and click <b>Add</b> to create an API key.</li>
  <li>Copy the key (34 letters and numbers) and paste it below. It is kept on this computer only, never in backups.</li></ol>
  <p class="tm" style="font-size:12px">One key works for every network. Etherscan's free plan covers Ethereum, Arbitrum One, Optimism and Polygon among others; some networks (for example Base, BNB Smart Chain, Avalanche) need a paid plan.</p>`;
const CMC_HELP = `<p>Prices from CoinMarketCap need a free API key:</p>
  <ol><li>Open <a href="https://pro.coinmarketcap.com/signup" target="_blank" rel="noopener">pro.coinmarketcap.com/signup</a> and choose the free <b>Basic</b> plan.</li>
  <li>After confirming your email, the API key is shown on the <a href="https://pro.coinmarketcap.com/account" target="_blank" rel="noopener">dashboard</a> (Copy Key).</li>
  <li>Paste it below. It is kept on this computer only, never in backups.</li></ol>
  <p class="tm" style="font-size:12px">The free plan has daily prices for about the last 12 months. For older dates, use Coinbase, DefiLlama or import a prices CSV.</p>`;
const KEYS = {
  etherscan: { title: "Add your Etherscan API key", help: () => ETHERSCAN_HELP, name: "Etherscan", placeholder: "e.g. ABCD1234…" },
  coinmarketcap: { title: "Add your CoinMarketCap API key", help: () => CMC_HELP, name: "CoinMarketCap", placeholder: "e.g. 1a2b3c4d-…" },
};
function askKey(kind, then) {
  const k = KEYS[kind];
  modal(k.title, `${k.help()}<label>API key</label><input name="key" required autocomplete="off" placeholder="${esc(k.placeholder)}" />`, {
    okText: "Save key",
    onOk: async (f) => {
      await api("PUT", "/api/keys", { [kind]: f.get("key").trim() });
      toast("Key saved");
      if (then) setTimeout(then, 0);
    },
  });
}
const askEtherscanKey = (then) => askKey("etherscan", then);
async function importHistory(w, btn) {
  const k = await api("GET", "/api/keys");
  if (!k.etherscan.set) return askEtherscanKey(() => importHistory(w, btn));
  const have = S.wspan?.[w.name];
  const today = new Date().toISOString().slice(0, 10);
  modal(`Import history: ${w.name}`, `<p>Choose the dates to bring in from ${esc(w.network)}. Leave a date empty for no limit on that side.</p>
    <div class="row2"><div><label>From</label><input type="date" name="from" max="${today}" /></div>
    <div><label>To</label><input type="date" name="to" max="${today}" /></div></div>
    <p class="tm" style="font-size:12px">${have ? `Already in your books: ${esc(fmtDay(have.from))} to ${esc(fmtDay(have.to))}. ` : ""}Transactions already in your books are skipped, so overlapping dates are safe. Dates are UTC.</p>`, {
    okText: "Import",
    onOk: (f) => {
      const from = f.get("from") || "", to = f.get("to") || "";
      if (from && to && from > to) throw new Error("The From date is after the To date");
      runImportHistory(w, btn, { from, to });
    },
  });
}

async function runImportHistory(w, btn, range) {
  btn.disabled = true;
  btn.textContent = "Importing… (can take a minute)";
  try {
    const r = await api("POST", `/api/wallets/${w.id}/history`, range);
    await refresh();
    const notes = [
      r.alreadyThere ? `${plural(r.alreadyThere, "transaction")} already in your books were skipped.` : "",
      r.spam ? `${plural(r.spam, "fake or spam token transfer")} (for example a "USDC" that isn't the real USDC) were kept out of your books. Review them on Transactions → More Actions → Review fake and spam tokens.` : "",
      r.spamRemoved ? `${plural(r.spamRemoved, "fake token transfer")} that an earlier import had added ${r.spamRemoved === 1 ? "was" : "were"} taken out of your books.` : "",
      r.zeroValue ? `${plural(r.zeroValue, "zero-value token transfer")} (a common scam that plants look-alike addresses in your history) were ignored.` : "",
      r.skippedTokens ? `${plural(r.skippedTokens, "token transfer")} with unusual token names (often spam) were left out.` : "",
      r.truncated ? "This wallet has more history than one import reads (200,000 records of each kind). Import it in smaller date ranges, or import the rest as CSV." : "",
    ].filter(Boolean);
    modal(`Imported ${plural(r.imported, "transaction")}`, `<p>Read ${plural(r.read.transactions, "transaction")}, ${plural(r.read.internal, "internal transfer")} and ${plural(r.read.tokenTransfers, "token transfer")} for <b>${esc(w.name)}</b> on ${esc(w.network)} from Etherscan${range.from || range.to ? `, dated ${range.from ? esc(fmtDay(range.from)) : "the start"} to ${range.to ? esc(fmtDay(range.to)) : "today"}` : ""}.</p>
      ${r.from ? `<p>Dates added: <b>${esc(fmtDay(r.from))}</b> to <b>${esc(fmtDay(r.to))}</b>.</p>` : ""}
      ${notes.map((n) => `<p class="tm">${esc(n)}</p>`).join("")}
      <p class="tm">Not read: NFTs. Next: Get prices, then review the new transactions.</p>`, {
      cancelText: "Close", okText: "View transactions",
      onOk: () => ((S.tx.wallet = w.name), (S.tx.tab = "all"), go("transactions")),
    });
  } catch (e) {
    if (/API key/.test(e.message) && /refused/.test(e.message)) askEtherscanKey(() => runImportHistory(w, btn, range));
    else toast(e.message);
    btn.disabled = false;
    btn.textContent = "Import history";
  }
}

// ---------- New transactions, fetched each time the app is opened ----------
async function fetchNewTransactions() {
  let results;
  try {
    ({ results } = await api("POST", "/api/wallets/fetch-new", undefined, undefined, true));
  } catch {
    return; // The page itself already shows when the app isn't running.
  }
  const added = results.filter((r) => r.imported);
  const failed = results.filter((r) => r.error);
  const n = added.reduce((sum, r) => sum + r.imported, 0);
  // Show the new figures, unless that would close a window or wipe something being typed or ticked.
  const busy = $("#modal-root").innerHTML || !$("#drawer").hidden || $(".menu") || S.tx.selected.size || S.view === "settings" || document.activeElement?.matches("input,select,textarea");
  if ((n || (results.length && S.view === "wallets")) && !busy) await refresh();
  const say = [
    n ? `Added ${plural(n, "new transaction")} (${added.map((r) => r.wallet).join(", ")})${busy ? ". Open a page again to see them" : ""}` : "",
    failed.length ? `Could not fetch new transactions for ${failed.map((r) => r.wallet).join(", ")}: ${failed[0].error}` : "",
  ].filter(Boolean);
  if (say.length) toast(say.join(". "));
}

// ---------- Live balances (shared by Wallets and Reconciliation) ----------
async function refreshBalances(btn) {
  btn.disabled = true;
  btn.textContent = "Reading…";
  try {
    const r = await api("POST", "/api/wallets/refresh");
    await refresh();
    const read = r.results.filter((x) => x.ok).length;
    const failed = r.results.filter((x) => x.error);
    if (failed.length)
      modal(`Read ${plural(read, "wallet")}`, `<p>These could not be read. Check the address, or try again later (public APIs sometimes limit requests).</p>
        <div class="err-box">${failed.map((x) => `${esc(x.wallet)}: ${esc(x.error)}`).join("\n")}</div>`, { cancelText: "Close" });
    else toast(read ? `Read ${plural(read, "wallet")} from the networks` : "No wallet has an address that can be read");
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
    btn.textContent = "⟳ Refresh balances";
  }
}

// ---------- DeFi Positions ----------
S.df = { asOf: "" };
const KIND_NAMES = { supplied: "Supplied", collateral: "Collateral", borrowed: "Borrowed", lp: "Liquidity", staked: "Staked", reward: "Unclaimed reward" };
async function renderDefi(ct) {
  const d = await api("GET", `/api/defi?${qs({ asOf: S.df.asOf })}`);
  const t = d.tiles;
  const tile = (l, v, s, cls = "") => `<div class="tile"><div class="st-l">${l}</div><div class="st-v ${cls}">${v}</div><div class="st-s">${s}</div></div>`;
  ct.innerHTML = `<div class="ph"><div><h2>DeFi Positions</h2><div class="sub">Positions held in lending, staking and liquidity protocols, from snapshots you import (the protocol's own app or explorer is the source). Values use the latest recorded price on or before the date.</div></div>
      <div class="acts" style="align-items:center"><label style="margin:0">As of</label><input type="date" id="df-asof" value="${esc(S.df.asOf || d.asOf || "")}" style="width:auto" />
      <a class="bt bt-g" href="/api/defi/template.csv">⬇ Template</a><button class="bt" id="df-imp">⬆ Import positions</button></div></div>
    ${d.recordedLines ? `<div class="tiles">
      ${tile("Assets in DeFi", usd(t.assets), "Supplied, collateral, liquidity, staked")}
      ${tile("Borrowed", usd(t.borrowed), "Owed to protocols", num(t.borrowed) ? "neg" : "")}
      ${tile("Net position", usd(t.net), `as of ${esc(d.asOf || "—")}`, tone(t.net))}
      ${tile("Unclaimed rewards", usd(t.rewards), "Not income until claimed")}
      ${tile("Protocols", String(t.protocols), plural(d.recordedLines, "line") + " recorded")}
    </div>
    ${d.unpriced.length ? `<div class="card" style="padding:10px 16px"><span class="warn">⚠ No price recorded for ${d.unpriced.map(esc).join(", ")} on or before ${esc(d.asOf)}.</span> <a href="#prices">Record or fetch prices</a> to value them.</div>` : ""}
    ${d.protocols.map((p) => `<div class="card"><div class="card-h"><div><h3>${esc(p.protocol)}</h3><div class="sub">${plural(p.lines.length, "position")} · snapshot ${esc(p.lines[0]?.asOf || "")}</div></div><div class="st-v ${tone(p.net)}" style="font-size:18px">${usd(p.net)}</div></div>
      <div class="tw"><table><thead><tr><th>Wallet</th><th>Market</th><th>Kind</th><th>Asset</th><th class="r">Quantity</th><th class="r">Price</th><th class="r">Value</th><th>Source</th></tr></thead><tbody>
      ${p.lines.map((l) => `<tr><td>${esc(l.wallet || "—")}</td><td>${esc(l.market)}</td><td><span class="chip ${l.kind === "borrowed" ? "red" : l.kind === "reward" ? "yel" : "grn"}">${esc(KIND_NAMES[l.kind] || l.kind)}</span></td><td><b>${esc(l.asset)}</b></td>
        <td class="r">${qty(l.quantity)}</td><td class="r">${l.price ? price(l.price) : `<span class="warn">not priced</span>`}</td><td class="r ${l.kind === "borrowed" ? "neg" : ""}">${l.value === null ? "—" : usd(l.kind === "borrowed" ? -num(l.value) : l.value)}</td>
        <td class="tm">${esc(l.source)}${l.evidence ? `<div style="font-size:11px">${esc(l.evidence)}</div>` : ""}</td></tr>`).join("")}
      </tbody></table></div></div>`).join("")}
    <div class="card"><h3>Tie-out by asset</h3><div class="sub">What you hold (wallet balance read from the network + net in DeFi) against the books at ${esc(d.asOf || "the date")}. Wallet balances come from Refresh balances on Wallet/Bank Connection.</div>
      ${d.tie.length ? `<div class="tw"><table><thead><tr><th>Asset</th><th class="r">Wallet (API)</th><th class="r">In DeFi (net)</th><th class="r">Total</th><th class="r">Books</th><th class="r">Difference</th></tr></thead><tbody>
        ${d.tie.map((r) => `<tr><td><b>${esc(r.asset)}</b></td><td class="r">${r.wallet === null ? `<span class="tm">not read</span>` : qty(r.wallet)}</td><td class="r">${qty(r.inDefi)}</td><td class="r">${qty(r.total)}</td><td class="r">${qty(r.books)}</td>
          <td class="r ${r.difference === null ? "tm" : num(r.difference) ? "neg" : "pos"}">${r.difference === null ? "—" : num(r.difference) ? qty(r.difference) : "✓ 0"}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">No positions on or before this date.</div>`}</div>`
    : `<div class="card empty"><h3>No DeFi positions yet</h3><p>Download the template, fill in one row per position (Wallet, Protocol, Market, Kind, Asset, Quantity, As Of, Source, Evidence), and import it.<br>Kinds: supplied, collateral, borrowed, lp, staked, reward, or none for "checked, nothing held".</p>
      <a class="bt bt-g" href="/api/defi/template.csv">⬇ Template</a> <button class="bt" id="df-imp2">⬆ Import positions</button></div>`}
    <div class="card"><h3>Imports</h3><div class="sub">Each import is kept as one batch. Removing a batch removes all its lines and is written to the audit trail.</div>
      ${d.imports.length ? `<div class="tw"><table><thead><tr><th>Imported</th><th>File</th><th class="r">Lines</th><th>Snapshot dates</th><th></th></tr></thead><tbody>
        ${d.imports.map((i) => `<tr><td class="mono tm">${esc(dt(i.at))}</td><td>${esc(i.file)}</td><td class="r">${i.lines}</td><td class="mono">${i.dates.map(esc).join(", ")}</td><td><button class="bt bt-g bt-sm" data-rmb="${esc(i.batch)}">Remove</button></td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">Nothing imported yet.</div>`}</div>`;
  $("#df-asof").onchange = (e) => ((S.df.asOf = e.target.value), renderDefi(ct));
  const imp = async () => {
    const f = await pickFile();
    if (!f) return;
    const r = await api("POST", `/api/defi/import?${qs({ file: f.name })}`, await f.text(), "text/csv");
    if (r.issues.length)
      return modal("Nothing was imported", `<p>Fix these rows in <b>${esc(f.name)}</b> and import the file again. A file with any problem imports nothing.</p>
        <div class="err-box">${r.issues.slice(0, 50).map((i) => `Row ${i.row}: ${esc(i.message)}`).join("\n")}</div>`, { cancelText: "Close" });
    toast(`Imported ${plural(r.imported, "position line")} from ${f.name}`);
    refresh();
  };
  $("#df-imp").onclick = imp;
  if ($("#df-imp2")) $("#df-imp2").onclick = imp;
  ct.querySelectorAll("[data-rmb]").forEach((b) => (b.onclick = () => modal("Remove this import?", "<p>All lines from this file are removed. The removal is written to the audit trail.</p>", { okText: "Remove", danger: true, onOk: async () => (await api("DELETE", `/api/defi/imports/${b.dataset.rmb}`), refresh()) })));
}

// ---------- Integrations ----------
S.ig = { tab: "quickbooks" };
async function renderIntegrations(ct) {
  const d = await api("GET", "/api/integrations");
  const tabs = [["quickbooks", "QuickBooks"], ["netsuite", "NetSuite"], ["api", "API Spec"], ["webhooks", "Webhooks"]];
  const json = (v) => `<pre class="mono" style="white-space:pre-wrap;max-height:520px;overflow:auto;background:var(--bg);padding:12px;border-radius:8px;border:1px solid var(--border)">${esc(JSON.stringify(v, null, 2))}</pre>`;
  const body =
    S.ig.tab === "quickbooks" ? `<h3>QuickBooks Online: Journal Entry</h3><div class="sub">How the first ${d.quickbooks.length} of ${plural(d.entries, "journal entry").replace("entrys", "entries")} would be shaped for QuickBooks' JournalEntry object. Account names would be mapped to your QuickBooks accounts.</div>${d.quickbooks.length ? json(d.quickbooks) : `<div class="empty">No journal entries yet.</div>`}`
    : S.ig.tab === "netsuite" ? `<h3>NetSuite: Journal Entry</h3><div class="sub">The same entries shaped as NetSuite journalentry records (debit/credit per line, externalId for de-duplication).</div>${d.netsuite.length ? json(d.netsuite) : `<div class="empty">No journal entries yet.</div>`}`
    : S.ig.tab === "api" ? `<h3>API Spec</h3><div class="sub">This app's own JSON API, served at the same address as the app (http://localhost:3000). Every write is recorded in the audit trail.</div>
      <div class="tw"><table><thead><tr><th>Method</th><th>Path</th><th>What it does</th></tr></thead><tbody>${d.api.map((r) => `<tr><td class="mono">${esc(r.method)}</td><td class="mono">${esc(r.path)}</td><td>${esc(r.what)}</td></tr>`).join("")}</tbody></table></div>`
    : `<h3>Webhooks</h3><div class="sub">Proposed events. Nothing is sent: there is no outgoing connection in this app.</div>
      <div class="tw"><table><thead><tr><th>Event</th><th>When</th></tr></thead><tbody>${d.webhooks.map((w) => `<tr><td class="mono">${esc(w.event)}</td><td>${esc(w.when)}</td></tr>`).join("")}</tbody></table></div>`;
  ct.innerHTML = `<div class="ph"><div><h2>Integrations & Exports</h2><div class="sub">Previews only: nothing is sent to QuickBooks, NetSuite or anywhere else. To move data today, use the CSV downloads on Reports, Tax Engine and Journal Entries.</div></div></div>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${S.ig.tab === k ? "act" : ""}" data-ig="${k}">${n}</button>`).join("")}</div>
    <div class="card">${body}</div>`;
  ct.querySelectorAll("[data-ig]").forEach((b) => (b.onclick = () => ((S.ig.tab = b.dataset.ig), renderIntegrations(ct))));
}

// ---------- Audit Trail ----------
S.au = { entity: "", search: "" };
async function renderAudit(ct) {
  const d = await api("GET", "/api/audit");
  const entities = [...new Set(d.entries.map((e) => e.entity))].sort();
  const c = d.chain;
  const chainText = c.firstBroken >= 0 ? `<span class="neg">⚠ The chain is broken at entry ${c.firstBroken + 1}: an entry was changed or removed outside the app.</span>`
    : `<span class="pos">✓ Chain intact</span>${c.unhashed ? ` <span class="tm">(${c.unhashed} older entries from before hashing)</span>` : ""}`;
  ct.innerHTML = `<div class="ph"><div><h2>Audit Trail & Snapshots</h2><div class="sub">${plural(c.total, "entry").replace("entrys", "entries")} · ${plural(d.snapshots.length, "snapshot")} · ${chainText}</div></div>
      <div class="acts"><button class="bt" id="au-snap">📸 Take Snapshot</button></div></div>
    ${d.snapshots.length ? `<div class="card"><h3>Snapshots</h3><div class="sub">A fingerprint (SHA-256) of the books at a moment, to prove later they haven't changed</div><div class="tw"><table><thead><tr><th>Taken</th><th>Label</th><th class="r">Transactions</th><th class="r">Wallets</th><th class="r">Prices</th><th>Hash</th></tr></thead><tbody>
      ${d.snapshots.map((x) => `<tr><td class="mono">${esc(dt(x.at))}</td><td>${esc(x.label)}</td><td class="r">${x.counts.transactions}</td><td class="r">${x.counts.wallets}</td><td class="r">${x.counts.prices}</td><td class="mono" title="${esc(x.hash)}">${esc(x.hash.slice(0, 16))}…</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    <div style="display:flex;gap:8px;margin-bottom:10px"><select id="au-ent" style="width:auto"><option value="">All entities</option>${entities.map((e) => `<option ${e === S.au.entity ? "selected" : ""}>${esc(e)}</option>`).join("")}</select>
      <input id="au-q" placeholder="Search details…" value="${esc(S.au.search)}" style="max-width:280px" /></div>
    <div class="card" style="padding:0"><div class="tw" id="au-tbl"></div></div>`;
  const draw = () => {
    const q = S.au.search.toLowerCase();
    const rows = d.entries.filter((e) => (!S.au.entity || e.entity === S.au.entity) && (!q || `${e.action} ${e.entity} ${e.details}`.toLowerCase().includes(q)));
    $("#au-tbl").innerHTML = rows.length ? `<table><thead><tr><th>Timestamp (UTC)</th><th>Action</th><th>Entity</th><th>Details</th><th>User</th><th>Hash</th></tr></thead><tbody>
      ${rows.map((e) => `<tr><td class="mono">${esc(e.at.slice(0, 19).replace("T", " "))}</td><td><span class="chip">${esc(e.action)}</span></td><td>${esc(e.entity)}</td><td>${esc(e.details)}</td><td class="tm">${esc(e.user || "—")}</td><td class="mono tm" title="${esc(e.hash || "")}">${e.hash ? esc(e.hash.slice(0, 10)) + "…" : "—"}</td></tr>`).join("")}</tbody></table>`
      : `<div class="empty">No audit entries match.</div>`;
  };
  draw();
  $("#au-ent").onchange = (e) => ((S.au.entity = e.target.value), draw());
  $("#au-q").oninput = (e) => ((S.au.search = e.target.value), draw());
  $("#au-snap").onclick = () => modal("Take Snapshot", `<label>Label</label><input name="label" placeholder="e.g. Month-end close, November 2024" />`, {
    okText: "Take Snapshot",
    onOk: async (f) => { const r = await api("POST", "/api/snapshots", { label: f.get("label") }); toast(`Snapshot taken: ${r.hash.slice(0, 12)}…`); refresh(); },
  });
}

// ---------- Database ----------
const bytes = (n) => (n === null || n === undefined ? "—" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
async function renderDatabase(ct) {
  const d = await api("GET", "/api/database");
  ct.innerHTML = `<div class="ph"><div><h2>Database Management</h2><div class="sub">${esc(d.engine)} · ${d.autoSave ? "Active: every change is saved straight away" : "Not saved"}</div></div>
      <div class="acts"><a class="bt bt-g" href="/api/transactions.csv">📄 Export CSV</a><a class="bt" href="/api/backup">💾 Download Backup</a></div></div>
    <div class="tiles">${tileHtml("Storage Engine", "JSON file", "On this computer")}${tileHtml("Auto-Save", d.autoSave ? "Active" : "Off", d.autoSave ? "Every change saved instantly" : "Memory only")}
      ${tileHtml("Total Records", d.totalRecords.toLocaleString(), `Across ${d.tables.length} tables`)}${tileHtml("Data Size", bytes(d.fileBytes), `${d.saves} saves since the app started · last ${d.lastSave ? esc(dt(d.lastSave)) : "—"}`)}</div>
    <div class="grid g2" style="align-items:start"><div>
      <div class="card"><h3>Data Tables</h3><table><thead><tr><th>Table</th><th class="r">Records</th><th class="r">Est. Size</th></tr></thead><tbody>
        ${d.tables.map((t) => `<tr><td>${esc(t.table)}</td><td class="r">${t.records.toLocaleString()}</td><td class="r">${bytes(t.bytes)}</td></tr>`).join("")}</tbody></table></div>
      <div class="card"><h3>💾 Where your books are saved</h3><div class="sub">Only on this computer. Download a backup regularly and keep it somewhere safe.</div>
        <div class="mono" style="word-break:break-all">${esc(d.file || "Not saved to a file")}</div></div></div>
    <div>
      <div class="card"><h3>📦 Backup & Restore</h3><div class="sub">Download a backup file, or restore from one. Useful for moving to another computer.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="bt bt-g" href="/api/backup">⬇ Download JSON Backup</a><button class="bt bt-g" id="db-restore">⬆ Restore from JSON</button>
        <button class="bt bt-g" id="db-undo" ${d.canUndoRestore ? "" : "disabled"}>↶ Undo last restore</button><a class="bt bt-g" href="/api/transactions.csv">📄 Export Transactions CSV</a></div>
        <p class="tm" style="font-size:12px">A backup is checked fully before it's restored; a file with any problem restores nothing.</p></div>
      <div class="card" style="border-color:var(--red)"><h3>⚠️ Danger Zone</h3><div class="sub">Clear every wallet, transaction, price and setting. The audit trail is kept, and a copy of the current file is saved next to it first.</div>
        <button class="bt bt-danger" id="db-clear">🗑️ Clear Entire Database</button></div></div></div>
    <div class="card"><h3>Database Activity Log</h3>${d.log.length ? `<table><thead><tr><th>Timestamp (UTC)</th><th>Action</th><th>Details</th></tr></thead><tbody>
      ${d.log.map((l) => `<tr><td class="mono">${esc(dt(l.at))}</td><td>${esc(l.action)}</td><td class="tm">${esc(l.details)}</td></tr>`).join("")}</tbody></table>` : `<div class="tm">No backups, restores or clears yet. Changes are saved automatically.</div>`}</div>`;
  $("#db-restore").onclick = async () => {
    const f = await pickFile(".json,application/json");
    if (!f) return;
    let body;
    try { body = JSON.parse(await f.text()); } catch { return toast("That file isn't a JSON backup."); }
    modal("Restore this backup?", `<p>Your current books are replaced by <b>${esc(f.name)}</b>. You can undo this afterwards.</p>`, {
      okText: "Restore", danger: true,
      onOk: async () => { const r = await api("POST", "/api/restore", body); toast(`Restored ${plural(r.restored.transactions, "transaction")}`); refresh(); },
    });
  };
  $("#db-undo").onclick = () => modal("Undo last restore?", "<p>Puts back the books from just before the last restore.</p>", {
    okText: "Undo restore", onOk: async () => { await api("POST", "/api/restore/undo"); toast("Restore undone"); refresh(); },
  });
  $("#db-clear").onclick = () => modal("Clear Entire Database?", `<p>This empties your books. Type <b>CLEAR</b> to confirm.</p><input name="confirm" autocomplete="off" />`, {
    okText: "Clear everything", danger: true,
    onOk: async (f) => { await api("POST", "/api/clear", { confirm: f.get("confirm") }); toast("Books cleared"); refresh(); },
  });
}

// ---------- Settings ----------
const LABEL_HELP = {
  income: "Generic crypto income, taxed at value when received", staking: "Staking reward (income)", mining: "Mining reward (income)", airdrop: "Airdrop (income)",
  interest: "Interest or lending yield (income)", gift_in: "Gift received", gift_out: "Gift given (removed at cost, expensed)", lost: "Lost or stolen (removed at cost, expensed)",
  cost: "Payment for goods or services (a disposal at market value, plus an expense)", internal_transfer: "Move between your own wallets (not taxable)",
};
async function renderSettings(ct) {
  const d = await api("GET", "/api/settings/summary");
  const s = d.settings;
  const tax = await api("GET", "/api/tax");
  const years = [...new Set([...tax.years, new Date().getUTCFullYear()])].sort();
  const theme = localStorage.getItem("cl-theme") || "dark";
  ct.innerHTML = `<div class="ph"><div><h2>Settings</h2><div class="sub">How the books are calculated and shown. Every change is written to the audit trail.</div></div>
      <div class="acts"><button class="bt" id="st-save">Save settings</button></div></div>
    <div class="grid g2" style="align-items:start"><div>
      <div class="card"><h3>Tax Configuration</h3>
        <label>Cost Basis Method</label><select id="st-method">${[["FIFO", "FIFO (first in, first out)"], ["LIFO", "LIFO (last in, first out)"], ["HIFO", "HIFO (highest cost first)"]].map(([v, n]) => `<option value="${v}" ${s.method === v ? "selected" : ""}>${n}</option>`).join("")}</select>
        <label>Lot pooling</label><select id="st-pool"><option value="wallet" ${s.pooling === "wallet" ? "selected" : ""}>Per wallet (each wallet has its own lots)</option><option value="universal" ${s.pooling === "universal" ? "selected" : ""}>Universal (one pool per asset)</option></select>
        <label>Jurisdiction</label><select disabled><option>United States (long-term after 365 days)</option></select>
        <label>Tax Year</label><select id="st-year"><option value="">Latest year with a disposal</option>${years.map((y) => `<option ${s.taxYear === y ? "selected" : ""}>${y}</option>`).join("")}</select>
        <label>Base Currency</label><select disabled><option>USD</option></select>
        <p class="tm" style="font-size:12px">Only the US and USD are supported so far.</p></div>
      <div class="card"><h3>Transaction prices</h3>
        <label>Use a recorded price up to this many days before the transaction</label><input id="st-match" type="number" min="0" max="7" value="${s.priceMatchDays}" />
        <p class="tm" style="font-size:12px">0 = only a price recorded for the transaction's own UTC day.</p>
        <label>Flag a token's latest price as stale after (days)</label><input id="st-stale" type="number" min="1" max="3650" value="${s.priceStaleDays}" /></div>
      <div class="card"><h3>Reconciliation</h3>
        <label>Tolerance (units of the asset)</label><input id="st-tol" value="${esc(s.reconTolerance)}" inputmode="decimal" />
        <p class="tm" style="font-size:12px">A difference up to this is counted as matched. Default 0.00000001 (one satoshi).</p></div>
    </div><div>
      <div class="card"><h3>Appearance</h3><select id="st-theme">${[["system", "Match my system"], ["light", "Light"], ["dark", "Dark"]].map(([v, n]) => `<option value="${v}" ${theme === v ? "selected" : ""}>${n}</option>`).join("")}</select>
        <p class="tm" style="font-size:12px">Saved in this browser only; it doesn't change your books.</p></div>
      <div class="card"><h3>New transactions</h3>
        <label style="display:flex;gap:8px;align-items:center"><input id="st-auto" type="checkbox" style="width:auto" ${s.autoFetch === false ? "" : "checked"} /> Fetch new transactions when I open the app</label>
        <p class="tm" style="font-size:12px">For EVM wallets where you have pressed Import history once with the To date empty. Uses your Etherscan key.</p></div>
      <div class="card"><h3>API keys</h3><div class="sub">Etherscan is used by Import history on EVM wallets; CoinMarketCap by Get prices when you pick it. Kept on this computer, never in backups.</div>
        <div id="st-keys" class="tm">…</div></div>
      ${S.user ? `<div class="card"><h3>Sign-in</h3><div class="sub">Signed in as <b>${esc(S.user)}</b></div><button class="bt bt-g" id="st-pw">Change password</button></div>` : ""}
      <div class="card"><h3>Labels (${d.labels.length})</h3><div class="sub">Set on a transaction to change how it's treated</div>
        ${d.labels.map((l) => `<div style="display:flex;gap:10px;padding:4px 0"><span class="chip pink" style="min-width:120px;text-align:center">${esc(l)}</span><span class="tm" style="font-size:12.5px">${esc(LABEL_HELP[l] || "")}</span></div>`).join("")}</div>
      <div class="card"><h3>Contacts (${S.state.contacts.length})</h3>${S.state.contacts.slice(0, 8).map((c) => `<span class="chip" style="margin:2px">${esc(c.name)}</span>`).join("") || `<span class="tm">None yet.</span>`}
        <div style="margin-top:8px"><a href="#contacts">Manage contacts →</a></div></div>
      <div class="card"><h3>Data Summary</h3><div class="status-list">${Object.entries(d.counts).map(([k, v]) => `<div><span>${esc({ wallets: "Connections", transactions: "Transactions", contacts: "Contacts", accounts: "GL accounts", prices: "Recorded prices", extBalances: "External balances", audit: "Audit entries", snapshots: "Snapshots" }[k] || k)}</span><span class="tm">${v.toLocaleString()}</span></div>`).join("")}</div></div>
    </div></div>`;
  api("GET", "/api/keys").then((k) => {
    const el = $("#st-keys");
    el.innerHTML = Object.entries(KEYS).map(([kind, def]) => `<div style="padding:4px 0">${def.name}: ${k[kind].set
      ? `<b>set</b> (ends …${esc(k[kind].ends)}) <button class="bt bt-g bt-sm" data-key-ch="${kind}">Change</button> <button class="bt bt-g bt-sm" data-key-rm="${kind}">Remove</button>`
      : `not set <button class="bt bt-g bt-sm" data-key-ch="${kind}">Add key</button>`}</div>`).join("");
    el.querySelectorAll("[data-key-ch]").forEach((x) => (x.onclick = () => askKey(x.dataset.keyCh, () => refresh())));
    el.querySelectorAll("[data-key-rm]").forEach((x) => (x.onclick = async () => { await api("PUT", "/api/keys", { [x.dataset.keyRm]: null }); toast("Key removed"); refresh(); }));
  }).catch(() => {});
  if ($("#st-pw")) $("#st-pw").onclick = () => modal("Change password", `<label>Current password</label><input name="current" type="password" required autocomplete="current-password" />
      <label>New password (at least 8 characters)</label><input name="next" type="password" required minlength="8" autocomplete="new-password" />
      <label>New password again</label><input name="again" type="password" required autocomplete="new-password" />`, {
    okText: "Change password",
    onOk: async (f) => {
      const v = Object.fromEntries(f);
      if (v.next !== v.again) throw new Error("The two new passwords are different");
      await api("POST", "/api/auth/password", { current: v.current, next: v.next });
      toast("Password changed. Other open sessions were signed out.");
    },
  });
  $("#st-theme").onchange = (e) => { localStorage.setItem("cl-theme", e.target.value); applyTheme(e.target.value); };
  $("#st-save").onclick = async () => {
    try {
      await api("PUT", "/api/settings", {
        method: $("#st-method").value, pooling: $("#st-pool").value, taxYear: $("#st-year").value ? Number($("#st-year").value) : null,
        priceMatchDays: Number($("#st-match").value), priceStaleDays: Number($("#st-stale").value), reconTolerance: $("#st-tol").value.trim(),
        ...($("#st-auto").checked === (s.autoFetch !== false) ? {} : { autoFetch: $("#st-auto").checked }),
      });
      S.tax.method = null;
      S.tax.year = null;
      toast("Settings saved");
      refresh();
    } catch (e) { toast(e.message); }
  };
}

// ---------- Help ----------
const HELP = [
  ["Getting started", [
    ["Your first time", `<ol>
      <li>Open <a href="#wallets">Wallet/Bank Connection</a> and add each wallet, exchange account and bank account (+ Add Connection).</li>
      <li>For an Ethereum-type (EVM) wallet, press <b>Import history</b> on its card. For others, open <a href="#transactions">Transactions</a> and import your transactions CSV (More Actions → Import transactions CSV). The columns are listed under "CSV files" below.</li>
      <li>Fix what the "Left to close" strip at the top shows: prices needed, transactions to categorise, transactions to review.</li>
      <li>Check the <a href="#dashboard">Dashboard</a>, then the <a href="#reports">Reports</a> and the <a href="#tax">Tax Engine</a>.</li>
      <li>Record a balance from a statement or explorer and run <a href="#reconciliation">Reconciliation</a>.</li>
      <li>Download a backup from <a href="#database">Database</a> now and then.</li></ol>
      <p>Just looking around? Load the sample data from Transactions → More Actions.</p>`],
    ["The Home page and signing in", `<p>Home (the first page when you open the app) introduces Crypto Ledger: why it exists, how it helps, how it works, and links to every page. The sign-in form is the panel on the right of Home; once you are signed in, that panel shows your name and buttons to open the Dashboard. Your figures are on the <a href="#dashboard">Dashboard</a> and in <a href="#reports">Reports</a>.</p>
      <p>Signing in protects your books on this computer. Sign out with the button at the top right. The app also signs everyone out when it is restarted.</p>`],
  ]],
  ["The pages", [
    ["Overview and Manage", `<ul>
      <li><b>Dashboard:</b> portfolio value, realized P&L, transactions, fees, holdings by asset or wallet, tax summary, system status.</li>
      <li><b>Wallet/Bank Connection:</b> your wallets and accounts. "Balance check" reads a wallet's real balance from the blockchain (Bitcoin, Stellar, Ethereum-type networks, including main tokens and tokens seen in imported history) and puts it next to the balance the software works out from your transactions, token by token, so you can see which tokens are missing transactions. "Import history" brings in an EVM wallet's transactions.</li>
      <li><b>Transactions:</b> every transaction, with tabs, search and filters. Click a row for details; tick rows to categorise, set a contact or label, or delete many at once.</li>
      <li><b>Contacts</b> and <b>Categories</b> (your chart of accounts).</li></ul>`],
    ["Reports and Accounting", `<ul>
      <li><b>Reports:</b> Balance Report, Balance Sheet, Profit &amp; Loss, Trial Balance &amp; Ledger, Journal Entry Report, Categorized Transactions, and Raw &amp; Processed Data, with Wallet and Token filters you can use together (Raw Data shows every transaction exactly as imported; Processed Data shows the same transactions with type, category, USD price and value, cost basis, gain or loss and warnings). Each has Export CSV.</li>
      <li><b>Tax Engine:</b> gains by tax year with FIFO, LIFO or HIFO; disposals (Form 8949 style), open lots, wash sales.</li>
      <li><b>Journal Entries:</b> every double-entry entry, checked as balanced.</li>
      <li><b>Reconciliation:</b> your books against balances from statements, explorers or the networks.</li></ul>`],
    ["Intelligence and Compliance", `<ul>
      <li><b>Prices:</b> the prices used to value transactions. "Get prices" fills missing days from Coinbase, CoinMarketCap or DefiLlama.</li>
      <li><b>DeFi Positions:</b> lending, staking and liquidity positions you import from a template.</li>
      <li><b>Audit Trail:</b> every change, who made it and when, in a chain that shows tampering.</li>
      <li><b>Integrations:</b> previews of QuickBooks and NetSuite entries. Nothing is sent.</li>
      <li><b>Database:</b> backup, restore and clear.</li>
      <li><b>Settings:</b> cost basis method, tax year, price and reconciliation rules, appearance, password.</li></ul>`],
  ]],
  ["CSV files", [
    ["Transactions CSV", `<p>Columns (the first row): <code>Date, Wallet, Sent Amount, Sent Currency, Received Amount, Received Currency, Fee Amount, Fee Currency, Value, Label, Description, TxHash</code></p>
      <p>Date like <code>2024-01-05 09:00:00</code> (UTC). Leave cells empty when they don't apply. A file with any bad row imports nothing, and the rows to fix are listed.</p>`],
    ["Prices CSV", `<p>Columns: <code>Asset, Date, Price</code>, for example <code>BTC, 2024-03-01, 62000</code>. One price per asset per day, in US dollars.</p>`],
    ["DeFi positions CSV", `<p>Download the template on <a href="#defi">DeFi Positions</a>. Columns: <code>Wallet, Protocol, Market, Kind, Asset, Quantity, As Of, Source, Evidence</code>. Kind is one of supplied, collateral, borrowed, lp, staked, reward, none.</p>`],
  ]],
  ["Questions", [
    ["Import an Ethereum (EVM) wallet's history", `<p>Works for Ethereum, Base, Arbitrum One, Optimism, Polygon PoS, BNB Smart Chain and Avalanche C-Chain.</p>
      <ol><li>Add the wallet on <a href="#wallets">Wallet/Bank Connection</a> with its network and public address (starts with 0x).</li>
      <li>Press <b>Import history</b> on its card. The first time, it asks for a free Etherscan API key and shows how to get one.</li>
      <li>Choose the <b>From</b> and <b>To</b> dates you want to bring in (leave one empty for no limit), then press Import. Transactions already in your books are skipped.</li>
      <li>Then press <b>Get prices</b> on Prices and review the new transactions.</li></ol>
      <p>After a first import with <b>To</b> left empty, the app fetches the wallet's new transactions by itself each time you open it, starting where it last stopped. A transaction made in the last 10 minutes is picked up the next time you open the app, or press Import history to get it now. You can turn this off in <a href="#settings">Settings</a>.</p>
      <p>It reads coin transactions, coins sent by contracts (internal transfers) and token transfers (ERC-20). NFTs are not read. Etherscan's free plan doesn't cover every network (for example Base, BNB Smart Chain and Avalanche need a paid plan); for those, import a CSV. Running it again only adds what's new. <b>Balance check</b> needs no key: it reads the coin, the main tokens (USDC, USDT, DAI, WETH, WBTC where they exist) and every token Import history has seen in the wallet.</p>`],
    ["Fake tokens: why is a USDC deposit missing?", `<p>Scammers make their own tokens named "USDC", "USDT" and so on and send them to many wallets, often from an address that looks like one you use, hoping you copy it next time you send money. On the blockchain these look like real deposits, but they are worth nothing.</p>
      <p><b>Import history</b> only accepts USDC, USDT, PYUSD, DAI, WETH and WBTC from their official token contracts. Other tokens using those names, tokens named like the network's own coin (an "ETH" token), and tokens whose name advertises a website or a reward are kept out of your books, balances and reports. Zero-value transfers are ignored.</p>
      <p>To see them, open <a href="#transactions">Transactions</a> → More Actions → <b>Review fake and spam tokens</b>. If one is a real token you own, press <b>Not spam</b>. If your books already had a fake token from an earlier import, run <b>Import history</b> again for those dates and it is taken out.</p>`],
    ["Which balance is correct: the blockchain or the software?", `<p>The blockchain. It is what the wallet really holds. The software works its balance out from the transactions in your books, so when the two differ, the books are missing something. On <a href="#wallets">Wallet/Bank Connection</a>, press <b>Balance check</b> on a wallet: it shows both balances side by side for every token, the difference, and where to look. "Software too low" means incoming transactions are missing; "Software too high" means outgoing transactions or fees are missing, or one was added twice. It also shows the day the software's balance first went below zero, which is usually just after the missing transaction.</p>`],
    ["Why does a transaction say \"price needed\"?", `<p>Its value in dollars isn't known. Press "Get prices" on <a href="#prices">Prices</a>, import a prices CSV, or type the value on the transaction.</p>`],
    ["Where do prices come from? (Coinbase, CoinMarketCap or DefiLlama)", `<p>On <a href="#prices">Prices</a>, pick the source next to <b>Get prices</b>:</p>
      <ul><li><b>Coinbase</b>: daily closing prices from Coinbase Exchange, no key needed, back many years, but only for coins Coinbase trades.</li>
      <li><b>CoinMarketCap</b>: covers far more coins. Needs a free API key (the app asks the first time and shows how to get one). The free plan has about the last 12 months; older days are listed as not fetched.</li>
      <li><b>DefiLlama</b>: no key needed, and also covers many small tokens traded only on decentralized exchanges, including older dates. Tokens are found by their contract address, which the app learns when you run <b>Import history</b>, so a look-alike token never gets the real token's price.</li></ul>
      <p>Each recorded price shows its source. You can switch source and press Get prices again to fill what's still missing.</p>`],
    ["Where are my books saved?", `<p>In the file <code>data\\books.json</code> inside the crypto-ledger folder, saved after every change. It is never uploaded to GitHub. Keep a copy with Database → Download backup.</p>`],
    ["Forgot my password", `<p>The password can't be read back. To make a new sign-in (your books are kept):</p>
      <ol><li>Stop the app: click the PowerShell window and press Ctrl+C.</li>
      <li>Rename the sign-in file. In PowerShell, run these one at a time:<pre>cd $HOME\\Documents\\crypto-ledger</pre><pre>Rename-Item data\\users.json users-old.json</pre></li>
      <li>Start the app again:<pre>pnpm api</pre></li>
      <li>Open http://localhost:3000 and create a new sign-in.</li></ol>`],
    ["How do I get the newest version?", `<p>Stop the app (Ctrl+C), then in PowerShell run these one at a time:</p>
      <pre>cd $HOME\\Documents\\crypto-ledger</pre><pre>git checkout main</pre><pre>git pull</pre><pre>pnpm install</pre><pre>pnpm api</pre>
      <p>Then open http://localhost:3000.</p>`],
    ["Does the app send my data anywhere?", `<p>No. Everything stays on this computer. Only "Get prices", "Balance check", "Refresh balances" and "Import history" contact public websites (Coinbase, mempool.space, Stellar Horizon, publicnode.com, Etherscan, CoinMarketCap, DefiLlama), and only when you press them. The one exception: opening the app fetches new transactions from Etherscan for EVM wallets you have already imported (turn it off in Settings). They receive the asset names, token contract addresses or the wallet address (and your Etherscan or CoinMarketCap key), nothing else.</p>`],
    ["I made a mistake. Can I undo it?", `<p>Edit or delete the transaction; the Audit Trail keeps a record. After a restore, Database → Undo restore puts the books back. Keeping regular backups is the safest way.</p>`],
  ]],
];
S.help = { q: "" };
function renderHelp(ct) {
  const words = S.help.q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (title, html) => words.every((w) => (title + " " + html.replace(/<[^>]+>/g, " ")).toLowerCase().includes(w));
  const sections = HELP.map(([group, items]) => [group, items.filter(([t, h]) => hit(t, h))]).filter(([, items]) => items.length);
  ct.innerHTML = `<div class="ph"><div><h2>Help</h2><div class="sub">How to use Crypto Ledger: getting started, every page, CSV files and common questions.</div></div>
      <div class="acts"><input id="hp-q" type="search" placeholder="Search help…" value="${esc(S.help.q)}" style="width:260px" /></div></div>
    ${sections.length ? sections.map(([group, items]) => `<div class="card help"><h3>${esc(group)}</h3>
      ${items.map(([t, h], i) => `<details ${words.length || (group === "Getting started" && i === 0) ? "open" : ""}><summary>${esc(t)}</summary><div class="help-b">${h}</div></details>`).join("")}</div>`).join("")
      : `<div class="card empty"><h3>Nothing found</h3><p>Try other words, or clear the search.</p></div>`}`;
  const q = $("#hp-q");
  q.oninput = () => {
    S.help.q = q.value;
    const pos = q.selectionStart;
    renderHelp(ct);
    const n = $("#hp-q");
    n.focus();
    n.setSelectionRange(pos, pos);
  };
}

// ---------- Start ----------
// Who is signed in (nothing shows when the app runs without sign-in).
fetch("/api/auth/status").then((r) => (r.ok ? r.json() : null)).then((a) => {
  if (!a?.user) return;
  const el = $("#tb-user");
  el.hidden = false;
  el.innerHTML = `<span class="tm">${esc(a.user)}</span> <button class="bt bt-g bt-sm" id="signout">Sign out</button>`;
  $("#signout").onclick = async () => {
    await fetch("/api/auth/signout", { method: "POST" });
    location.replace("/#signin");
  };
  S.user = a.user;
}).catch(() => {});
window.addEventListener("hashchange", route);
window.go = go;
route().then(fetchNewTransactions);
