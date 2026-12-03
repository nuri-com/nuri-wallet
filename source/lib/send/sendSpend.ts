import { maxAmountForSpend } from "../bitcoin/maxAmountForSpend";
import { maxFundAmountSats } from "../../services/swapkit/SwapKitArkadeIntentsCreate";

export type SendSpendRoute = {
  /** A bank swap: spends exactly the accepted option's sats. */
  swapPayout: boolean;
  /** A Lightning invoice, LNURL or mobile-money payout: funds an Arkade lockup. */
  lightning: boolean;
  /** An Arkade balance paying a Bitcoin address: a plain collaborative exit
   * (offboard) for every amount (swapkit #467). */
  arkadeToBitcoinAddress: boolean;
  /** What that exit takes out of the balance for an amount, or null while its
   * cost is unknown (the exit re-checks before the passkey). */
  exitSpend?: ((sats: number) => number) | null;
  /** The most that exit can deliver (the whole balance net of its fees), or
   * null while unknown. */
  exitMaxSats?: number | null;
};

/**
 * What leaves the wallet for an entered amount on the send screen.
 *
 * A Lightning target funds a lockup carrying the amount PLUS the lockup fee. A
 * Bitcoin address paid from Arkade leaves by a collaborative exit, which costs
 * the operator's exit fees on top. An onchain send to an address is a plain
 * transaction whose miner fee is reserved in the balance, so it spends what
 * was entered.
 */
export function sendSpendSats(sats: number, route: SendSpendRoute): number {
  if (route.swapPayout) return sats;
  if (route.lightning) return maxFundAmountSats(sats);
  if (route.arkadeToBitcoinAddress) return route.exitSpend ? route.exitSpend(sats) : sats;
  return sats;
}

/**
 * The largest amount that can be entered when `budgetSats` may leave the
 * wallet. The exit's maximum is stated, not searched (its cost is not a rising
 * curve, and spending the whole balance leaves no change to reserve for);
 * everything else is searched within the budget.
 */
export function maxSendableSats(budgetSats: number, route: SendSpendRoute): number {
  if (route.arkadeToBitcoinAddress && route.exitMaxSats != null) return route.exitMaxSats;
  return maxAmountForSpend(budgetSats, (sats) => sendSpendSats(sats, route));
}
