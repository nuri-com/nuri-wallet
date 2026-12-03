// lib/wirex/payoutReview.ts
// What the review of a Bank & card payment states (operation.html boards 2
// and 7): who is paid, what leaves the account (the price's debit, the fee
// included, in the currency it leaves in) and, when that differs, what the
// recipient gets; the same figure both ways is "No fee". A price that does not
// say what leaves states the amount and no third row, never "No fee".
import type { ReviewInput } from "../send/reviewRows";

/** The glyph a payout currency is written with ("€ 6.20"). */
export function payoutGlyph(code: string): string {
  const upper = code.toUpperCase();
  if (upper === "GBP") return "\u00a3";
  if (upper === "USD" || upper === "USDC" || upper === "WUSD") return "$";
  return "\u20ac";
}

export function payoutFigure(code: string, amount: number): string {
  return `${payoutGlyph(code)} ${amount.toFixed(2)}`;
}

export function payoutReview(params: {
  name: string | null;
  detail: string | null;
  /** What the recipient is sent, in their currency. */
  amount: number;
  currency: string;
  /** What leaves the account for it, or null when the price does not say. */
  debit: { amount: number; currency: string } | null;
}): ReviewInput {
  const { name, detail, amount, currency, debit } = params;
  const to = { kind: "person" as const, name, detail };
  if (!debit) return { to, send: { text: payoutFigure(currency, amount) }, receive: null };
  const same =
    payoutGlyph(debit.currency) === payoutGlyph(currency) &&
    Math.round(debit.amount * 100) === Math.round(amount * 100);
  return {
    to,
    send: { text: payoutFigure(debit.currency, debit.amount) },
    receive: same ? "same" : { text: payoutFigure(currency, amount) },
  };
}

/**
 * A price older than this is asked again before the review's Send signs it:
 * the account's quotes run out, and a signature over a stale one only fails.
 */
export const PAYOUT_PRICE_FRESH_MS = 30_000;

/** Whether a fresh price for the same payment still says what the review said. */
export function samePayoutDebit(
  shown: { amount: number; currency: string } | null,
  fresh: { amount: number; currency: string } | null,
): boolean {
  if (!shown || !fresh) return shown === fresh;
  return (
    payoutGlyph(shown.currency) === payoutGlyph(fresh.currency) &&
    Math.round(shown.amount * 100) === Math.round(fresh.amount * 100)
  );
}
