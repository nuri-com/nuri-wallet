// A bank or card payout leaves the Wirex balance the moment Wirex accepts it,
// but the balance read only shows it once the ledger has caught up. Until then
// the card row kept showing money that was already on its way out.
//
// The payout is debited optimistically and parked under its transfer id. The
// in-flight watcher announces how the transfer ended: a failed one takes the
// debit back, a completed one just lets the next read stand.

import {
  rememberOptimisticMove,
  takeOptimisticMove,
} from "../../lib/balance/pendingOptimisticMoves";
import { isPayoutCurrencyToken, type PayoutCurrency } from "../../lib/wirex/cardPayout";
import { EventBus } from "../events/AppEventBusService";
import { MoneyInFlightStore, type InFlightOutcomePayload } from "../money/MoneyInFlightStore";
import { wirexAccountService } from "./WirexAccountService";

let listening = false;
// Its own key space inside the card scope: swap credits are parked there by
// order id, and an order's outcome must never claim a payout's debit.
const parkKey = (transferId: string | null | undefined) => {
  const id = String(transferId ?? "").trim();
  return id ? `payout:${id}` : "";
};

function listenForOutcomes(): void {
  if (listening) return;
  listening = true;
  EventBus.on<InFlightOutcomePayload>(MoneyInFlightStore.OUTCOME, (payload) => {
    const handle = takeOptimisticMove("card", parkKey(payload?.id));
    if (handle == null) return;
    if (payload.outcome !== "failed") return;
    wirexAccountService.revertOptimisticBalance(handle);
    void wirexAccountService.silentRefresh(true);
  });
}

/** Which of the card's currencies a balance token is held in, or null. */
export function payoutTokenCurrency(token: { tokenSymbol: string }): PayoutCurrency | null {
  const shaped = { tokenAddress: "", balance: 0, tokenSymbol: token.tokenSymbol };
  if (isPayoutCurrencyToken(shaped, "EUR")) return "EUR";
  if (isPayoutCurrencyToken(shaped, "USD")) return "USD";
  return null;
}

/**
 * Debit an accepted payout now. `amount` is what leaves the account (fees
 * included when the quote stated them), in the currency of `token`, the
 * balance it is paid from. Nothing moves for an amount or token it cannot
 * state: the next read is the honest answer then.
 */
export async function applyWirexPayoutDebit(params: {
  transferId: string | null | undefined;
  amount: number | null | undefined;
  token: { tokenSymbol: string };
}): Promise<void> {
  const transferId = String(params.transferId ?? "").trim();
  const amount = Number(params.amount ?? Number.NaN);
  const currency = payoutTokenCurrency(params.token);
  if (!transferId || !currency || !Number.isFinite(amount) || amount <= 0) return;
  listenForOutcomes();
  const handle =
    currency === "USD"
      ? await wirexAccountService.applyOptimisticDebitIn(amount, "USD")
      : wirexAccountService.applyOptimisticDebit(amount);
  rememberOptimisticMove("card", parkKey(transferId), handle);
}
