// The life of a quote: when it was observed, and how long it may still
// decide an amount (#2329).
//
// A quote's age runs from the moment it was OBSERVED, not from the moment it
// was read. The price service hands out a cached observation when it still has
// one, so a rate that arrives late is already older than it looks: keeping
// only the price and dating it on arrival lets a 29-second-old quote look
// fresh for another 29 seconds. A rate therefore carries its observation time
// with it, and the 30-second bound applies to the quote itself.
import { QUOTE_PRICE_TTL_MS } from "../../services/pricing/BtcSpotPriceService";

/** The quote a prepared operation is bound to. */
export type BoundQuote = {
  /** When the price behind the amount was observed. */
  observedAt: number;
  /** The moment the quote stops being allowed to decide the amount. */
  deadline: number;
};

/** True while the quote may still decide an amount. */
export function quoteIsFresh(
  observedAt: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (observedAt == null) return false;
  return now - observedAt <= QUOTE_PRICE_TTL_MS;
}

/**
 * Bind a prepared operation to the quote its amount came from. `null` means
 * the amount did not come from a price (sats typed directly): nothing expires
 * it.
 */
export function bindQuote(observedAt: number | null | undefined): BoundQuote | null {
  if (observedAt == null) return null;
  return { observedAt, deadline: observedAt + QUOTE_PRICE_TTL_MS };
}

/** True while the bound quote may still decide the amount. */
export function boundQuoteIsFresh(
  bound: BoundQuote | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!bound) return true;
  return now <= bound.deadline;
}
