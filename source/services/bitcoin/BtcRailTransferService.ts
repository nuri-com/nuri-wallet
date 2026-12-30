// The transfer that moves sats between the two bitcoin rails. Neither direction
// is a swap — both rails are the same asset — so there is no route and no quote;
// these are the plain offboard/onboard sends the wallet already performs, wired
// with the bookkeeping the send path owns:
//
//   arkade → on-chain  offboard (collaborative exit) — arms the arkade outgoing
//                      balance hold first, or the post-broadcast refresh can
//                      publish a transient/zero arkade balance while change
//                      awaits the next round.
//   on-chain → arkade  board — a MuSig2 send to the arkade boarding address,
//                      gated by the on-chain miner fee so a max send fails
//                      before submission, not after.
//
// Kept as a service (not screen code) so the lifecycle is one place and unit
// testable.

import { sendArkadeBitcoinOnchain } from "../arkade/ArkadeSendService";
import { isArkadeMaxSendAmountError } from "../arkade/internal/maxSendAmount";
import { isArkadeVtxoTooFreshError } from "../arkade/internal/settlementExpiryGap";
import { isArkadeExitRepricedError } from "../arkade/internal/exitCost";
import { errMsg } from "../../lib/errorMessage";
import { EventBus } from "../events/AppEventBusService";
import { bitcoinBalanceStore } from "./BitcoinBalanceStore";
import {
  OnchainSendWalletUnavailableError,
  estimateOnchainSendFeeSats,
  isOnchainSendWalletReady,
  sendBitcoinOnchainFromMusig2,
} from "./OnchainSendService";
import { PendingBitcoinSendsStore } from "./PendingBitcoinSendsStore";

export type OffboardArkadeToOnchainResult = { txid: string; amountSats: number };
export type BoardOnchainToArkadeResult = { txid: string; amountSats: number };

/** Amount the receiver can get while leaving the current on-chain miner fee. */
export async function getOnchainToArkadeTransferableSats(
  onchainSpendableSats: number,
): Promise<number> {
  const spendable = Math.max(0, Math.trunc(Number(onchainSpendableSats) || 0));
  const feeSats = await estimateOnchainSendFeeSats();
  return Math.max(0, spendable - feeSats);
}

/**
 * Offboard the arkade balance to the wallet's on-chain address.
 *
 * Arms the arkade outgoing-balance hold before dispatch (long anchor, no TTL)
 * and clears it on success / reverts it on failure — the same lifecycle the
 * dedicated send screen arms. Throws on failure with the hold already reverted.
 */
export async function offboardArkadeToOnchain(params: {
  toAddress: string;
  amountSats: number;
  /** Awaited right before the exit is submitted (a prepared review's tap). */
  onBeforeBroadcast?: () => void | Promise<void>;
  /** The most the exit may take, fees included (what the review showed). */
  maxDebitSats?: number | null;
  /** False when the sats are not this wallet's own on-chain money (a swap's
   * provider deposit): nothing is announced as arriving in the on-chain
   * wallet, the swap's own order carries the move. */
  announceArrival?: boolean;
  /** When the outgoing balance hold is armed: "now" (a send's own flow) or
   * "beforeBroadcast" (a prepared review: nothing is held while the review is
   * read, the hold starts at the user's confirmation). The gross correction
   * after the exit is the same in both. */
  holdTiming?: "now" | "beforeBroadcast";
}): Promise<OffboardArkadeToOnchainResult> {
  const toAddress = String(params.toAddress || "").trim();
  const amountSats = Math.max(0, Math.trunc(Number(params.amountSats)));
  if (!toAddress) throw new Error("recipient address required");
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error("amount_sats must be positive");
  }

  const deferredHold = params.holdTiming === "beforeBroadcast";
  const armHold = (sats = amountSats) =>
    bitcoinBalanceStore.holdArkadeOutgoingBalance("btc_rail_offboard", sats);
  if (!deferredHold) armHold();
  try {
    const { txid, debitSats } = await sendArkadeBitcoinOnchain({
      address: toAddress,
      amountSats,
      // A prepared review holds nothing until the user confirms. The caller's
      // callback is what waits for that confirmation, so it runs FIRST and the
      // hold is armed only after it resolves — still before the exit is
      // submitted. A send passes its callback through untouched.
      ...(deferredHold
        ? {
            onBeforeBroadcast: async () => {
              await params.onBeforeBroadcast?.();
              // What leaves is the deposit plus the exit's fees: hold the
              // reviewed total, never less than the deposit. A smaller hold
              // would overwrite the anchor the review established and show fee
              // sats as spendable while the exit runs.
              const reviewed = Number(params.maxDebitSats);
              armHold(Number.isFinite(reviewed) && reviewed > amountSats ? reviewed : amountSats);
            },
          }
        : params.onBeforeBroadcast
          ? { onBeforeBroadcast: params.onBeforeBroadcast }
          : {}),
      ...(params.maxDebitSats != null ? { maxDebitSats: params.maxDebitSats } : {}),
    });
    // The exit adds its fees (the onchain output's and the settled coins'),
    // so the balance actually debited is `debitSats`, not `amountSats`.
    // Re-arm the anchor with the real figure or it waits on an overstated
    // balance and shows sats that are no longer spendable.
    if (debitSats !== amountSats) {
      bitcoinBalanceStore.holdArkadeOutgoingBalance("btc_rail_offboard_gross", debitSats);
    }
    bitcoinBalanceStore.clearArkadeOutgoingBalanceHold("btc_rail_offboard_success");
    if (txid && params.announceArrival !== false) {
      void PendingBitcoinSendsStore.add({
        txid,
        amountSats,
        toAddress,
        source: "arkade",
        toRail: "onchain",
        settlesOnchain: true,
      }).catch(() => {});
    }
    EventBus.emit("bitcoin:refresh");
    return { txid, amountSats };
  } catch (error) {
    bitcoinBalanceStore.revertArkadeOutgoingBalance("btc_rail_offboard_error");
    throw new Error(formatArkadeOffboardError(error));
  }
}

/**
 * Board the on-chain balance into the arkade wallet via its boarding address.
 *
 * Reserves the on-chain miner fee before sending so a max send that leaves no
 * headroom is rejected up front. Throws before anything is broadcast when the
 * amount plus fee does not fit.
 */
export async function boardOnchainToArkade(params: {
  toAddress: string;
  amountSats: number;
  onchainSpendableSats: number;
  /** Awaited after signing, right before the broadcast (a prepared review's
   * tap: a spend signed without a prompt still waits for it). */
  beforeBroadcast?: () => Promise<void>;
}): Promise<BoardOnchainToArkadeResult> {
  const toAddress = String(params.toAddress || "").trim();
  const amountSats = Math.max(0, Math.trunc(Number(params.amountSats)));
  if (!toAddress) throw new Error("recipient address required");
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error("amount_sats must be positive");
  }

  const onchainSpendable = Math.max(0, Math.trunc(Number(params.onchainSpendableSats)));
  // Before the fee estimate: with no wallet loaded it falls back to the
  // smallest spend and the move would fail later, after the review (#2086).
  if (!isOnchainSendWalletReady()) throw new OnchainSendWalletUnavailableError();
  const feeSats = await estimateOnchainSendFeeSats();
  if (amountSats + feeSats > onchainSpendable) {
    throw new Error("amount exceeds available balance after fees");
  }

  const result = await sendBitcoinOnchainFromMusig2({
    toAddress,
    amountSats,
    ...(params.beforeBroadcast ? { onBeforeBroadcast: params.beforeBroadcast } : {}),
  });
  if (result.txid) {
    void PendingBitcoinSendsStore.add({
      txid: result.txid,
      amountSats,
      toAddress,
      source: "onchain",
      toRail: "arkade",
    }).catch(() => {});
  }
  EventBus.emit("bitcoin:refresh");
  return { txid: result.txid, amountSats };
}

// The arkade offboard rejects a too-fresh VTXO and a dust change with typed
// errors. The Move sheet's transfer path has no amount field to correct, so the
// rejection is stated on the failure view instead — same wording the dedicated
// send screen uses.
export function formatArkadeOffboardError(error: unknown): string {
  if (isArkadeVtxoTooFreshError(error)) {
    const remainingMs = Number.isFinite(error.availableAtMs) ? error.availableAtMs - Date.now() : 0;
    const remainingMinutes = Math.ceil(remainingMs / 60_000);
    if (remainingMinutes >= 60) {
      return `Funds cannot be moved now. Try again in about ${Math.ceil(remainingMs / 3_600_000)}h.`;
    }
    if (remainingMinutes > 0) {
      return `Funds cannot be moved now. Try again in about ${remainingMinutes} min.`;
    }
    return "Funds cannot be moved now. Please try again later.";
  }
  if (isArkadeExitRepricedError(error)) {
    return "The fees changed. Check the amount and try again.";
  }
  if (isArkadeMaxSendAmountError(error)) {
    return `Max ${Math.max(0, Math.trunc(error.maxAmountSats))} available`;
  }
  const belowMin = /ark_to_btc_amount_below_minimum[\s\S]*?min_receive_sats=(\d+)/.exec(
    errMsg(error, ""),
  );
  if (belowMin) {
    return `Minimum ${belowMin[1]} sats`;
  }
  return errMsg(error, "Something went wrong. Please try again.");
}
