import { useEffect } from "react";

import {
  btcSpotPriceService,
  isQuoteUsable,
  QUOTE_PRICE_TTL_MS,
} from "../../services/pricing/BtcSpotPriceService";
import type { FiatCode } from "../tokens";

const REQUOTE_DEBOUNCE_MS = 600;

/**
 * Refetch fiat-per-BTC while an amount is being typed, debounced, so the sats
 * actually sent reflect a fresh price.
 *
 * Gated on the RAW digits, not the derived sats: in fiat mode a failed initial
 * price load leaves the derived amount at 0 forever, and gating on that would
 * mean the rate never recovers. A failed refetch keeps the last known price —
 * there is no per-keystroke error to surface.
 *
 * `currency` is the currency the fiat digits are typed in: the price has to be
 * in that same currency, or the sats sent are the wrong amount.
 *
 * The price travels with the moment it was OBSERVED (`onPrice` gets both):
 * the service hands out a cached observation when it still has one, and a
 * quote that is already old must not look fresh to the consumer (#2329).
 */
export function useLiveBtcPrice(
  active: boolean,
  currency: FiatCode,
  satsDigits: string,
  fiatDigits: string,
  onPrice: (price: number, observedAt: number) => void,
): void {
  useEffect(() => {
    if (!active) return;
    const hasInput =
      (satsDigits && Number.parseInt(satsDigits, 10) > 0) ||
      (fiatDigits && Number(fiatDigits || "0") > 0);
    if (!hasInput) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const snapshot = await btcSpotPriceService.getFresh(currency, QUOTE_PRICE_TTL_MS);
          if (cancelled) return;
          if (isQuoteUsable(snapshot, QUOTE_PRICE_TTL_MS)) {
            onPrice(snapshot.price as number, snapshot.updatedAt);
          }
        } catch {}
      })();
    }, REQUOTE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `onPrice` is a setState updater in both consumers — stable by identity.
  }, [active, currency, satsDigits, fiatDigits, onPrice]);
}
