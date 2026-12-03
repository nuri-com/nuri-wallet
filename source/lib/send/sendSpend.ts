import { maxAmountForSpend } from "../bitcoin/maxAmountForSpend";
import { maxFundAmountSats } from "../../services/swapkit/SwapKitArkadeIntentsCreate";
import { LIGHTNING_TO_BITCOIN_SPREAD_MULTIPLIER } from "../../services/swapkit/LightningToBitcoinLimits";

export type SendSpendRoute = {
  /** A bank swap: spends exactly the accepted option's sats. */
  swapPayout: boolean;
  /** A Lightning invoice, LNURL or mobile-money payout: funds an Arkade lockup. */
  lightning: boolean;
  /** An Arkade balance paying a Bitcoin address, over the Lightning corridor. */
  arkadeToBitcoinAddress: boolean;
  /** The corridor floor; below it the corridor is not offered. */
  corridorMinSats: number;
  /** The corridor ceiling (the live Lightning send maximum). Above it an
   * Arkade balance pays a Bitcoin address by a collaborative exit instead. */
  corridorMaxSats?: number;
  /** What that exit takes out of the balance for an amount, or null while its
   * cost is unknown (the exit re-checks before the passkey). */
  exitSpend?: ((sats: number) => number) | null;
  /** The most that exit can deliver (the whole balance net of its fees), or
   * null while unknown. */
  exitMaxSats?: number | null;
};

/** Whether this amount leaves Arkade by a collaborative exit, not the corridor. */
export function sendsByExit(sats: number, route: SendSpendRoute): boolean {
  return (
    route.arkadeToBitcoinAddress && route.corridorMaxSats != null && sats > route.corridorMaxSats
  );
}

/**
 * What leaves the wallet for an entered amount on the send screen.
 *
 * A Lightning target funds a lockup carrying the amount PLUS the lockup fee; a
 * Bitcoin address paid from Arkade over the corridor adds the provider's spread
 * first. The spread is not known until it quotes, so the observed ~2.2% band is
 * reserved: over-reserving refuses a send the corridor might have taken,
 * under-reserving accepts one it cannot. An on-chain send to an address is a
 * plain transaction whose miner fee is reserved in the balance, so it spends
 * what was entered; reserving the spread there too refused amounts it pays.
 */
export function sendSpendSats(sats: number, route: SendSpendRoute): number {
  if (route.swapPayout) return sats;
  if (route.lightning) return maxFundAmountSats(sats);
  if (sendsByExit(sats, route)) return route.exitSpend ? route.exitSpend(sats) : sats;
  if (route.arkadeToBitcoinAddress && sats >= route.corridorMinSats) {
    return maxFundAmountSats(Math.ceil(sats * LIGHTNING_TO_BITCOIN_SPREAD_MULTIPLIER));
  }
  return sats;
}

/**
 * The largest amount that can be entered when `budgetSats` may leave the
 * wallet. An Arkade payment to a Bitcoin address takes two routes, the
 * corridor up to its ceiling and the exit above it. The exit's maximum is
 * stated, not searched (its cost is not a rising curve, and spending the whole
 * balance leaves no change to reserve for), so it wins whenever it is above
 * the ceiling; otherwise the corridor's figure is searched within the budget.
 */
export function maxSendableSats(budgetSats: number, route: SendSpendRoute): number {
  const { corridorMaxSats, exitMaxSats } = route;
  if (
    route.arkadeToBitcoinAddress &&
    corridorMaxSats != null &&
    exitMaxSats != null &&
    exitMaxSats > corridorMaxSats
  ) {
    return exitMaxSats;
  }
  return maxAmountForSpend(budgetSats, (sats) =>
    sendSpendSats(sats, { ...route, corridorMaxSats: undefined }),
  );
}
