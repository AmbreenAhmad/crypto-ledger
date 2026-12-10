import type { Asset, Transaction, TxKind } from "./types.js";

const INCOME_LABELS = new Set(["income", "staking", "mining", "airdrop", "interest"]);

/** Derives the accounting kind of a normalized transaction from its legs and label. */
export function classify(tx: Transaction, baseCurrency: Asset): TxKind {
  const isFiat = (a?: { asset: Asset }) => !!a && a.asset === baseCurrency;
  const { sent, received, label } = tx;

  if (sent && received) {
    // Same asset on both legs (or an explicit label) is a move between own wallets.
    if (label === "internal_transfer" || sent.asset === received.asset) return "transfer";
    if (isFiat(sent)) return "buy";
    if (isFiat(received)) return "sell";
    return "trade";
  }
  if (received) {
    if (isFiat(received)) return "fiat_deposit";
    if (label && INCOME_LABELS.has(label)) return "income";
    return "deposit";
  }
  if (sent) {
    if (isFiat(sent)) return "fiat_withdrawal";
    if (label === "gift_out") return "gift_out";
    if (label === "lost") return "lost";
    if (label === "cost") return "cost";
    return "withdrawal";
  }
  if (tx.fee) return "fee_only";
  throw new Error(`Transaction ${tx.id} has no sent, received or fee leg`);
}
