import { maxAmountForSpend } from "../bitcoin/maxAmountForSpend";
import { maxFundAmountSats } from "../../services/swapkit/SwapKitArkadeIntentsCreate";
import {
  type SendSplitCoin,
  planSendChangeSplit,
} from "../../services/arkade/internal/sendChangeSplit";
import { arkadeSendableSats } from "../../services/arkade/internal/sendMinimums";

export type SendSpendRoute = {
  /** A Lightning invoice or LNURL: funds an Arkade lockup. */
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

function coinTotalSats(coins: readonly SendSplitCoin[]): number {
  let total = 0;
  for (const coin of coins) {
    const sats = Number(coin?.value);
    if (Number.isFinite(sats) && sats > 0) total += Math.trunc(sats);
  }
  return total;
}

/**
 * The figure the send screen states as available: the largest amount its own
 * gate accepts (#1709). The gate takes an amount when what leaves fits the
 * balance AND the Arkade coins can fund it without change under the node's
 * floor (`planSendChangeSplit`): change of 0 or of at least the floor. So the
 * largest accepted amount is either the largest whose spend fits the balance,
 * an exact spend of every coin (no change), or the largest that leaves the
 * floor as change, whichever the coins allow. Stating only the last one put
 * the figure up to ~330 sats under what was accepted.
 *
 * `reserveSats` is the node's VTXO floor for an Arkade send, else 0. Without
 * the coins (not read yet, or a send the change rule does not apply to) the
 * balance less the floor is stated, as before: every amount up to it can go
 * out. An exit keeps its own maximum.
 */
export function acceptedMaxSats(input: {
  budgetSats: number;
  route: SendSpendRoute;
  reserveSats: number;
  coins: readonly SendSplitCoin[] | null;
}): number {
  const { route, coins } = input;
  const budget = Math.max(0, Math.floor(Number(input.budgetSats) || 0));
  const floor = Math.max(0, Math.trunc(Number(input.reserveSats) || 0));
  // An exit spends every coin and states its own maximum; no change rule.
  if (route.arkadeToBitcoinAddress || floor === 0 || coins === null || coins.length === 0) {
    const reserved = floor > 0 ? (arkadeSendableSats(budget, floor) ?? budget) : budget;
    return maxSendableSats(reserved, route);
  }
  const spendFor = (sats: number) => sendSpendSats(sats, route);
  const accepted = (sats: number): boolean => {
    if (!(sats > 0)) return false;
    const spend = spendFor(sats);
    if (spend > budget) return false;
    return planSendChangeSplit(coins, spend, floor).kind !== "refuse";
  };
  const coinTotal = coinTotalSats(coins);
  const candidates = [
    // The most whose spend fits the balance.
    maxAmountForSpend(budget, spendFor),
    // The most whose spend fits the coins: spending all of them leaves no change.
    maxAmountForSpend(Math.min(budget, coinTotal), spendFor),
    // The most that leaves exactly the floor as change.
    maxAmountForSpend(Math.min(budget, Math.max(0, coinTotal - floor)), spendFor),
  ];
  return candidates.reduce((best, sats) => (sats > best && accepted(sats) ? sats : best), 0);
}
