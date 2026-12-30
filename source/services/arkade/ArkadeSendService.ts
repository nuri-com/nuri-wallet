// Prod-tier service: outgoing Bitcoin onchain sends from the arkade wallet.
// The flow is a native Ark collaborative exit — `Ramps.offboard` hands the
// recipient address to the Ark server, which settles the VTXOs into an onchain
// output inside its batch. No swap provider is involved, and the onchain fee is
// deducted from the offboarded amount, so the user needs no onchain balance.
//
// Cross-cutting helpers (emitTrace, truncateForLog, getOrCreateWallet,
// withTimeout, etc.) are imported back from the legacy debug service during the
// prod/debug migration.

import { holdBackgroundTime } from "../../lib/backgroundTime";
import { ArkAddress, DustChangeError, Ramps, SettlementEventType } from "@arkade-os/sdk";
import { bytesToHex } from "../../lib/crypto";
import { errMsg } from "../../lib/errorMessage";
import { shortTime } from "../../lib/logShared";
import { withOutgoingBrowserApproval } from "./internal/browserApproval";
import { paymentTimed, paymentTimingEnabled, paymentTimingMark } from "../../lib/paymentTiming";
import {
  clearPendingBatchCommitmentTx,
  setPendingBatchCommitmentTx,
} from "./internal/batchCommitment";
import { emitTrace, logArkadeWalletSignTrace } from "./internal/logging";
import { ArkadeMaxSendAmountError } from "./internal/maxSendAmount";
import { fetchArkNodeInfoWithRetry, getRecentArkNodeInfo } from "./internal/network";
import { assertArkadeRecoveryCsvCompatible } from "./internal/recovery";
import {
  ArkadeVtxoTooFreshError,
  latestVtxoExpiryMs,
  parseSettlementMinExpiryGapMs,
} from "./internal/settlementExpiryGap";
import { rememberSettlementMinExpiryGapMs } from "./internal/vtxoSettleability";
import {
  type ArkadeExitCost,
  ArkadeExitRepricedError,
  exitBudgetSats,
  pickExitCoins,
} from "./internal/exitCost";
import { grossUpOffboardSats } from "./internal/offboardGrossUp";
import { planSendChangeSplit } from "./internal/sendChangeSplit";
import {
  assertMeetsVtxoMinimum,
  requireVtxoMinimumSats,
  vtxoMinimumSatsOrNull,
} from "./internal/sendMinimums";
import { createArkadeServerSwapIntent } from "./internal/swapIntents";
import { truncateForLog } from "./internal/utils";
import { invalidateVtxoListCache } from "./internal/vtxoPagination";
import { getOrCreateWallet } from "./internal/walletCache";
import { arkadeServerConfigService } from "./ArkadeServerConfigService";
import { loadArkadeWalletSummary } from "./ArkadeWalletService";

type ArkadeSendCoin = Awaited<
  ReturnType<Awaited<ReturnType<typeof getOrCreateWallet>>["getSpendableVtxos"]>
>[number];

/**
 * The coins the wallet itself would spend for an ark send, read the same way
 * `wallet.send` reads them, or null when the wallet cannot answer.
 *
 * Null is "no opinion": a wallet that cannot be read must never turn a send
 * into a refusal.
 */
export async function readSendChangeCoins(): Promise<ArkadeSendCoin[] | null> {
  try {
    return await paymentTimed("arkade send split", async () => {
      const wallet = await getOrCreateWallet();
      // A spend reads the coin list. The list cache may hold rows fetched
      // before the last spend, so it goes first: the coins a send may spend
      // are read fresh (#2329).
      invalidateVtxoListCache(wallet.indexerProvider);
      return await wallet.getSpendableVtxos({ withRecoverable: false });
    });
  } catch {
    return null;
  }
}

/**
 * The change split for an offchain send of `amountSats` that is not routed
 * through `sendArkadeToArk` (the Lightning lockup funding calls `wallet.send`
 * itself). Same planner, same coins, same node floor; an unreadable node or
 * wallet answers `auto` and the send keeps its previous behaviour.
 */
export async function planArkadeSendChange(amountSats: number) {
  const nodeInfo = await getRecentArkNodeInfo(
    arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, ""),
  ).catch((): null => null);
  const minVtxoSats = vtxoMinimumSatsOrNull(nodeInfo);
  if (minVtxoSats === null) return { kind: "auto" as const };
  return planSendChangeSplit(await readSendChangeCoins(), amountSats, minVtxoSats);
}

// Server-declared onchain-output floor. An offboard creates a real onchain UTXO,
// so the Ark server rejects anything below `utxoMinAmount` (330 sats on mainnet
// today; it was 3,000 and the server moves it). Read live rather than hardcoded.
const ARKADE_OFFBOARD_FALLBACK_MIN_SATS = 3000;

/**
 * The smallest offboard the server will accept, read live.
 *
 * The floor applies to the RECEIVER's output, and `grossUpOffboardSats` already
 * adds the onchain output fee on top of it, so this is `utxoMinAmount` alone.
 * A UI that states a hardcoded figure goes stale the moment the server moves —
 * it moved from 3000 to 330 without anything here changing.
 */
export async function getArkadeOnchainSendMinimumSats(): Promise<number> {
  const info = await fetchArkNodeInfoWithRetry(
    arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, ""),
  ).catch((): null => null);
  const serverMinSats = toSatsNumber(info?.utxoMinAmount);
  return Number.isFinite(serverMinSats) && serverMinSats > 0
    ? Math.trunc(serverMinSats)
    : ARKADE_OFFBOARD_FALLBACK_MIN_SATS;
}

/**
 * The smallest ark-to-ark send the node accepts (its `vtxoMinAmount`), read
 * live, or null when the node cannot be read. The send itself re-reads it and
 * fails closed, so null only means the screen has no figure to state.
 */
export async function getArkadeArkSendMinimumSats(): Promise<number | null> {
  const info = await fetchArkNodeInfoWithRetry(
    arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, ""),
  ).catch((): null => null);
  return vtxoMinimumSatsOrNull(info);
}

/**
 * What an exit from this wallet costs (see `exitCost.ts`), from the operator's
 * live fee programs and the coins the exit would read. Null while either
 * cannot be read: the exit itself re-reads both and refuses before the
 * passkey, so null only means the screen has no figure to reserve.
 */
export async function readArkadeExitCost(): Promise<ArkadeExitCost | null> {
  try {
    const [info, wallet] = await Promise.all([
      fetchArkNodeInfoWithRetry(arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, "")),
      getOrCreateWallet(),
    ]);
    const feeInfo = info?.fees;
    if (!feeInfo) return null;
    const coins = await wallet.getSpendableVtxos({
      withRecoverable: true,
      withUnrolled: false,
      genericallySpendableOnly: true,
    });
    return { feeInfo, coins, minChangeSats: vtxoMinimumSatsOrNull(info) ?? 0 };
  } catch {
    return null;
  }
}

function toSatsNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export type ArkadeOnchainSendResult = {
  txid: string;
  /** What the offboard actually debits from the arkade balance: the receiver
   * amount grossed up with the on-chain output fee. Callers that anchor the
   * outgoing balance must use this, not the receiver amount. */
  offboardSats: number;
  /** All that leaves the arkade balance: `offboardSats` plus the input fees of
   * the coins the exit settled. */
  debitSats: number;
};

export async function sendArkadeBitcoinOnchain(params: {
  address: string;
  amountSats: number;
  /** Fires after preflight and approval, immediately before the offboard is
   * submitted — the irreversible boundary (see sendArkadeToArk). */
  onBeforeBroadcast?: () => void | Promise<void>;
  /** The most the exit may take from the balance, fees included: the figure
   * the user reviewed. More (fees or coins changed since) is refused before
   * the passkey. */
  maxDebitSats?: number | null;
}): Promise<ArkadeOnchainSendResult> {
  const address = String(params.address || "").trim();
  const amountSats = Number(params.amountSats);

  if (!address) {
    throw new Error("recipient address required");
  }
  // No floor of our own: the Ark server states dust and the offboard's output
  // fee, and it refuses what it cannot accept with those exact numbers. A
  // second figure here would only ever disagree with it.
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error("amount_sats must be positive");
  }

  const startedAtMs = Date.now();
  const sats = Math.trunc(amountSats);
  logArkadeWalletSignTrace("send_bitcoin_onchain_entry", {
    sats,
    recipient: truncateForLog(address, 90),
    expected_next: "collaborative_exit_offboard",
  });
  emitTrace({
    atMs: startedAtMs,
    op: "send_bitcoin_onchain",
    status: "attempt",
    detail: `sats=${sats} recipient=${truncateForLog(address, 90)}`,
  });
  let stage = "init";
  try {
    const wallet = await getOrCreateWallet();
    await assertArkadeRecoveryCsvCompatible(wallet, "send_bitcoin_onchain");

    stage = "read_server_info";
    const providerInfo = await fetchArkNodeInfoWithRetry(
      arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, ""),
    ).catch((): null => null);
    const feeInfo = providerInfo?.fees;
    if (!feeInfo) {
      throw new Error("arkade_offboard_missing_fee_info");
    }
    const serverMinSats = toSatsNumber(providerInfo?.utxoMinAmount);
    const minReceiveSats =
      Number.isFinite(serverMinSats) && serverMinSats > 0
        ? Math.trunc(serverMinSats)
        : ARKADE_OFFBOARD_FALLBACK_MIN_SATS;
    logArkadeWalletSignTrace("send_bitcoin_onchain_minimum_check", {
      status: "ok",
      sats,
      min_receive_sats: minReceiveSats,
      min_source: Number.isFinite(serverMinSats) && serverMinSats > 0 ? "server" : "fallback",
      expected_next: sats >= minReceiveSats ? "check_available_balance" : "surface_minimum_error",
    });
    if (sats < minReceiveSats) {
      throw new Error(
        `ark_to_btc_amount_below_minimum requested=${sats} min_receive_sats=${minReceiveSats}`,
      );
    }

    stage = "check_balance";
    // The onchain fee is deducted from the offboard amount, so the wallet only
    // has to hold the requested sats — no separate funding amount as with the
    // former chain swap.
    // Read the coins exactly as `Ramps.offboard()` reads them. The operator no
    // longer refuses a freshly made coin, it charges it instead, so every
    // spendable coin can fund the exit; the fee is on each coin's whole value,
    // so the exit names the coins it needs (free ones first) rather than
    // settling, and paying for, the whole balance.
    // The coins a spend may use are read fresh: a cached list can still call
    // a just-spent coin spendable (#2329).
    invalidateVtxoListCache(wallet.indexerProvider);
    const coins = await wallet.getSpendableVtxos({
      withRecoverable: true,
      withUnrolled: false,
      genericallySpendableOnly: true,
    });

    // No pre-created intent. `settle()` signs a register-intent proof whose
    // outputs include this destination, so the approval flow derives the intent
    // from that PSBT — real script, real amount, matching the output the server
    // validates. Pre-building one here can only guess the amount.
    // What must ARRIVE is `sats`; the offboard has to spend that plus its own
    // output fee (see grossUpOffboardSats).
    const offboardSats = grossUpOffboardSats(sats, address, feeInfo);
    if (offboardSats > sats) {
      logArkadeWalletSignTrace("send_bitcoin_onchain_gross_up", {
        status: "ok",
        receiver_sats: sats,
        offboard_sats: offboardSats,
        output_fee_sats: offboardSats - sats,
        expected_next: "check_available_covers_gross_amount",
      });
    }
    const exitCoins = pickExitCoins(
      coins,
      feeInfo,
      offboardSats,
      vtxoMinimumSatsOrNull(providerInfo) ?? 0,
    );
    if (exitCoins.coins.length === 0) {
      // Covered, but only with change the operator refuses: offer the amount
      // that leaves exactly its floor as change. Otherwise the fees pushed the
      // send past the balance: offer the largest amount that still arrives in
      // full. Either way it is refused here, before the passkey.
      const availableSats = exitBudgetSats(coins, feeInfo);
      const minChangeSats = vtxoMinimumSatsOrNull(providerInfo) ?? 0;
      const maxReceiverSats =
        exitCoins.dustChangeSats !== undefined
          ? Math.max(0, Math.trunc(sats - (minChangeSats - exitCoins.dustChangeSats)))
          : Math.max(0, Math.trunc(availableSats - (offboardSats - sats)));
      logArkadeWalletSignTrace("send_bitcoin_onchain_max_amount_hint", {
        status: "available",
        requested_sats: sats,
        available_sats: Math.trunc(availableSats),
        max_amount_sats: maxReceiverSats,
        reason: exitCoins.dustChangeSats !== undefined ? "dust_change" : "fees_exceed_balance",
        expected_next: "ui_sets_max_amount_before_passkey",
      });
      throw new ArkadeMaxSendAmountError(maxReceiverSats);
    }

    const debitSats = offboardSats + exitCoins.inputFeesSats;
    const maxDebitSats = Number(params.maxDebitSats);
    if (params.maxDebitSats != null && Number.isFinite(maxDebitSats) && debitSats > maxDebitSats) {
      logArkadeWalletSignTrace("send_bitcoin_onchain_repriced", {
        status: "refused",
        sats,
        reviewed_debit_sats: Math.trunc(maxDebitSats),
        debit_sats: debitSats,
        expected_next: "ui_shows_new_price",
      });
      throw new ArkadeExitRepricedError(debitSats);
    }

    stage = "offboard";
    logArkadeWalletSignTrace("send_bitcoin_onchain_wallet_ready", {
      sats,
      expected_next: "settle_vtxos_into_onchain_output",
    });
    const offboardStartedAtMs = Date.now();
    const txid = String(
      await withOutgoingBrowserApproval(
        {
          kind: "bitcoin_offboard",
          title: "Approve Bitcoin Send",
          recipient: address,
          amountSats: sats,
          finalAmountSats: sats,
          note: `Exits ${sats} sats to a Bitcoin address.`,
          source: "arkade",
          approvalScope: "direct_send_session",
        },
        async () => {
          await params.onBeforeBroadcast?.();
          return new Ramps(wallet).offboard(
            address,
            feeInfo,
            BigInt(offboardSats),
            (event) => {
              // The batch's commitment transaction, straight from the Ark server.
              // The cosigner re-derives every tree message from it and refuses to
              // sign unless it pays this exact destination, so the tree round
              // cannot be steered — but it only ever reaches us here, in the
              // settle event stream.
              if (event?.type === SettlementEventType.TreeSigningStarted) {
                setPendingBatchCommitmentTx(String(event.unsignedCommitmentTx || ""));
              }
            },
            // Named, so only these coins are settled and charged.
            exitCoins.coins,
          );
        },
        {
          detail: `flow=arkade.offboard kind=bitcoin_offboard requested=${sats} recipient=${truncateForLog(address, 90)}`,
        },
      ),
    );

    console.log(
      `🔐 [${shortTime()} ArkadeSendService.sendBitcoinOnchain] amount=${sats} txid=${txid ? `${txid.slice(0, 16)}...` : "n/a"} durMs=${Date.now() - startedAtMs}`,
    );
    logArkadeWalletSignTrace("send_bitcoin_onchain_result", {
      status: "ok",
      sats,
      txid: txid || "n/a",
      offboard_dur_ms: Date.now() - offboardStartedAtMs,
      dur_ms: Date.now() - startedAtMs,
      expected_next: "refresh_wallet_summary",
    });
    emitTrace({
      atMs: Date.now(),
      op: "send_bitcoin_onchain",
      status: "ok",
      id: txid || undefined,
      detail: `sats=${sats} txid=${txid || "n/a"} durMs=${Date.now() - startedAtMs}`,
    });
    await loadArkadeWalletSummary({
      scheduleAutoClaim: false,
      scheduleAutoSettle: false,
    })
      .then((summary) => {
        logArkadeWalletSignTrace("send_bitcoin_onchain_balance_refreshed", {
          status: "ok",
          txid: txid || "n/a",
          available: summary.balanceAvailableSats,
          total: summary.balanceTotalSats,
          expected_next: "ui_reads_new_summary",
        });
      })
      .catch((error: unknown) => {
        logArkadeWalletSignTrace("send_bitcoin_onchain_balance_refreshed", {
          status: "failed",
          txid: txid || "n/a",
          err: truncateForLog(errMsg(error, "unknown"), 160),
          expected_next: "ui_can_manual_refresh",
        });
      });

    return { txid, offboardSats, debitSats };
  } catch (error: unknown) {
    // A dust-sized change VTXO is the one offboard rejection the caller can act
    // on: exiting the full balance leaves no change. Re-thrown as a typed max
    // hint so the UI offers that amount instead of a bare failure.
    if (error instanceof DustChangeError) {
      // The whole balance, as the exit can deliver it: each coin net of its
      // input fee, then the destination's own output fee.
      const maxAmountSats = await (async () => {
        const [wallet, info] = await Promise.all([
          getOrCreateWallet(),
          fetchArkNodeInfoWithRetry(
            arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, ""),
          ),
        ]);
        if (!info?.fees) return 0;
        const coins = await wallet.getSpendableVtxos({
          withRecoverable: true,
          withUnrolled: false,
          genericallySpendableOnly: true,
        });
        const budget = exitBudgetSats(coins, info.fees);
        const outputFee = grossUpOffboardSats(budget, address, info.fees) - budget;
        return Math.max(0, Math.trunc(budget - outputFee));
      })().catch(() => 0);
      logArkadeWalletSignTrace("send_bitcoin_onchain_result", {
        status: "failed",
        sats,
        stage,
        reason: "dust_change",
        change: String(error.change),
        dust_amount: String(error.dustAmount),
        max_amount_sats: maxAmountSats,
        dur_ms: Date.now() - startedAtMs,
        expected_next: "ui_offers_full_balance_exit",
      });
      emitTrace({
        atMs: Date.now(),
        op: "send_bitcoin_onchain",
        status: "failed",
        detail: `dust_change stage=${stage} sats=${sats} change=${error.change} dust=${error.dustAmount} maxAmountSats=${maxAmountSats}`,
      });
      throw new ArkadeMaxSendAmountError(maxAmountSats);
    }
    // The server rejects VTXOs that are still too far from expiry to settle.
    // Re-thrown as a typed error carrying when the offboard becomes possible, so
    // the UI can name the wait instead of showing the raw rejection.
    const minExpiryGapMs = parseSettlementMinExpiryGapMs(errMsg(error, ""));
    if (minExpiryGapMs !== null) {
      // The only place the gap is ever published. Persist it so the next send
      // and the balance can classify VTXOs BEFORE the server refuses one.
      await rememberSettlementMinExpiryGapMs(minExpiryGapMs);
      const expiryMs = await getOrCreateWallet()
        .then((wallet) => wallet.getVtxos())
        .then(latestVtxoExpiryMs)
        .catch((): null => null);
      const availableAtMs = expiryMs !== null ? Math.max(0, expiryMs - minExpiryGapMs) : 0;
      logArkadeWalletSignTrace("send_bitcoin_onchain_result", {
        status: "failed",
        sats,
        stage,
        reason: "vtxo_too_fresh_for_settlement",
        min_expiry_gap_ms: minExpiryGapMs,
        latest_vtxo_expiry_ms: expiryMs ?? "n/a",
        available_at_ms: availableAtMs,
        dur_ms: Date.now() - startedAtMs,
        expected_next: "ui_shows_retry_after_hint",
      });
      emitTrace({
        atMs: Date.now(),
        op: "send_bitcoin_onchain",
        status: "failed",
        detail: `vtxo_too_fresh stage=${stage} sats=${sats} gapMs=${minExpiryGapMs} availableAtMs=${availableAtMs}`,
      });
      throw new ArkadeVtxoTooFreshError(availableAtMs);
    }
    const failureDetail = truncateForLog(errMsg(error, "unknown"), 220);
    logArkadeWalletSignTrace("send_bitcoin_onchain_result", {
      status: "failed",
      sats,
      stage,
      dur_ms: Date.now() - startedAtMs,
      err: failureDetail,
      expected_next: "ui_shows_error",
    });
    emitTrace({
      atMs: Date.now(),
      op: "send_bitcoin_onchain",
      status: "failed",
      detail: `stage=${stage} sats=${sats} durMs=${Date.now() - startedAtMs} err=${failureDetail}`,
    });
    throw error;
  } finally {
    // Belongs to this batch only. A commitment left behind would be offered as
    // the next send's batch material, where the server would reject it — after
    // the user had already approved.
    clearPendingBatchCommitmentTx();
  }
}

// Prod-tier ark → ark offchain send. The recipient already holds an Ark
// address, so there is no swap: we arm a browser approval and hand the send to
// the offchain wallet directly. Lifted verbatim from the legacy debug
// `send_ark` flow so debug and prod share one implementation.
export async function sendArkadeToArk(params: {
  address: string;
  amountSats: number;
  /** Fires once the transaction is signed (after the passkey) and before the
   * SDK submits it: the irreversible boundary. The signer awaits it, so a
   * rejection here refuses the submit. A failed preflight or a cancelled
   * passkey never reaches it, so a caller recording "may have sent" here is
   * never stranded by a refusal that moved nothing, and its durable writes run
   * while the user confirms instead of before the prompt. */
  onBeforeBroadcast?: () => void | Promise<void>;
  /** Fires once the send's transaction is signed (after the passkey), before
   * the SDK submits it. See ArmSpendApprovalSummary.onSigned. */
  onSigned?: (txid: string) => void | Promise<void>;
}): Promise<string> {
  const address = String(params.address || "").trim();
  const amountSats = Number(params.amountSats);

  if (!address) {
    throw new Error("recipient address required");
  }
  // No floor of our own: the Ark server states dust and the offboard's output
  // fee, and it refuses what it cannot accept with those exact numbers. A
  // second figure here would only ever disagree with it.
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error("amount_sats must be positive");
  }

  const startedAtMs = Date.now();
  const sats = Math.trunc(amountSats);
  logArkadeWalletSignTrace("send_ark_entry", {
    sats,
    recipient: truncateForLog(address, 90),
    expected_next: "get_wallet_then_browser_approval",
  });
  emitTrace({
    atMs: startedAtMs,
    op: "send_ark",
    status: "attempt",
    detail: `sats=${sats} recipient=${truncateForLog(address, 90)}`,
  });
  // If the user leaves right after the passkey, iOS still lets this finish.
  const releaseBackgroundTime = holdBackgroundTime("ark-send");
  try {
    // The node's own floor, checked BEFORE an intent exists and before the user
    // is asked to approve anything. `wallet.send` would refuse the same amount
    // moments later, but by then the approval has been armed and a passkey
    // prompt has been spent on a send that could never go out. Fail closed when
    // the node cannot be read: an unknown floor is not a floor of zero, and the
    // offboard path already refuses on the same missing information.
    const nodeInfo = await paymentTimed("arkade node info", () =>
      getRecentArkNodeInfo(arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, "")),
    ).catch((): null => null);
    const minVtxoSats = requireVtxoMinimumSats(nodeInfo);
    logArkadeWalletSignTrace("send_ark_minimum_check", {
      status: "ok",
      sats,
      min_vtxo_sats: minVtxoSats,
      expected_next: sats >= minVtxoSats ? "create_swap_intent" : "surface_minimum_error",
    });
    assertMeetsVtxoMinimum(sats, minVtxoSats);
    // Above the floor, the swap intent is created on the Nuri server while the
    // wallet loads and its timelock is checked: none of them needs another.
    // Every check below still runs before anything is approved or signed; an
    // intent left by a failed check is never used.
    const swapIntent = paymentTimed("nuri swap intent", () =>
      createArkadeServerSwapIntent({
        kind: "ark_send",
        finalRecipient: address,
        finalAmountSats: sats,
        fundingAddress: address,
        fundingAmountSats: sats,
        op: "send_ark",
      }),
    );
    swapIntent.catch(() => {});
    const wallet = await paymentTimed("arkade wallet ready", () => getOrCreateWallet());
    logArkadeWalletSignTrace("send_ark_wallet_ready", {
      sats,
      expected_next: "wallet_send_requests_signatures",
    });
    // The amount is only half of what arkd checks. Every output has to clear
    // the same floor and the tx has to conserve sats exactly, so a send whose
    // change would land under it cannot exist at all: the server refuses it
    // with `output #1 amount is lower than min vtxo amount` after the passkey
    // has already been approved (issue #1595). Decide now, while nothing has
    // been signed: spend one more VTXO to lift the change over the floor, or
    // refuse with the largest amount that fits.
    const split = planSendChangeSplit(await readSendChangeCoins(), sats, minVtxoSats);
    const splitSelectedSats =
      split.kind === "grow"
        ? split.coins.reduce((sum, coin) => sum + Math.max(0, Math.trunc(Number(coin.value))), 0)
        : 0;
    logArkadeWalletSignTrace("send_ark_change_split", {
      status: split.kind,
      sats,
      min_vtxo_sats: minVtxoSats,
      selected_coins:
        split.kind === "grow" ? split.coins.length : split.kind === "refuse" ? 0 : "wallet",
      selected_sats:
        split.kind === "grow" ? splitSelectedSats : split.kind === "refuse" ? 0 : "wallet",
      // Output #0 is the recipient; the wallet's change is the only other
      // output an ark send generates.
      change_sats:
        split.kind === "grow" ? splitSelectedSats - sats : split.kind === "refuse" ? 0 : "wallet",
      ...(split.kind === "refuse" ? { max_amount_sats: split.maxSendableSats } : {}),
      side_effect: "none",
      expected_next:
        split.kind === "refuse" ? "ui_sets_max_amount_before_passkey" : "approval_armed",
    });
    if (split.kind === "refuse") {
      throw new ArkadeMaxSendAmountError(split.maxSendableSats);
    }
    const selectedVtxos = split.kind === "grow" ? split.coins : null;
    const decoded = ArkAddress.decode(address);
    if (decoded.hrp !== wallet.network.hrp) {
      throw new Error(
        `ark address network mismatch: expected ${wallet.network.hrp}, got ${decoded.hrp}`,
      );
    }
    await paymentTimed("arkade timelock check", () =>
      assertArkadeRecoveryCsvCompatible(wallet, "send_ark"),
    );
    const swapIntentId = await swapIntent;
    paymentTimingMark("approval armed");
    const txid = String(
      await withOutgoingBrowserApproval(
        {
          kind: "bitcoin_send",
          title: "Approve Ark Send",
          recipient: address,
          amountSats: sats,
          finalAmountSats: sats,
          note: "Browser approval required for outgoing Ark spends.",
          source: "arkade",
          approvalScope: "direct_send_session",
          swapIntentId,
          ...(params.onBeforeBroadcast || params.onSigned || paymentTimingEnabled()
            ? {
                onSigned: async (signedTxid: string) => {
                  paymentTimingMark("passkey done, transaction signed");
                  await params.onBeforeBroadcast?.();
                  await params.onSigned?.(signedTxid);
                },
              }
            : {}),
        },
        async () => {
          paymentTimingMark("approved, building and signing (passkey next)");
          // Dev builds: time the SDK's coin load on its own, to split its build time.
          const timedWallet = wallet as unknown as {
            getSpendableVtxos: (...args: unknown[]) => Promise<unknown>;
          };
          const loadCoins = timedWallet.getSpendableVtxos;
          if (paymentTimingEnabled()) {
            timedWallet.getSpendableVtxos = (...args: unknown[]) =>
              paymentTimed("SDK loads spendable coins", () => loadCoins.apply(wallet, args));
          }
          try {
            // `selectedVtxos` only when the split had to grow the wallet's own
            // pick to clear the node's floor: every other send keeps letting
            // the SDK choose.
            return await paymentTimed("arkade send (build, passkey, submit)", () =>
              withCoinSyncAhead(wallet, () =>
                selectedVtxos
                  ? wallet.send({
                      recipients: [{ address, amount: sats }],
                      selectedVtxos,
                    })
                  : wallet.send({
                      address,
                      amount: sats,
                    }),
              ),
            );
          } finally {
            if (paymentTimingEnabled()) timedWallet.getSpendableVtxos = loadCoins;
          }
        },
      ),
    );

    console.log(
      `🔐 [${shortTime()} ArkadeSendService.sendArk] amount=${sats} txid=${txid ? `${txid.slice(0, 16)}...` : "n/a"} durMs=${Date.now() - startedAtMs}`,
    );
    logArkadeWalletSignTrace("send_ark_result", {
      status: "ok",
      sats,
      txid: txid || "n/a",
      dur_ms: Date.now() - startedAtMs,
      expected_next: "refresh_wallet_summary",
    });
    emitTrace({
      atMs: Date.now(),
      op: "send_ark",
      status: "ok",
      id: txid || undefined,
      detail: `sats=${sats} txid=${txid || "n/a"} durMs=${Date.now() - startedAtMs}`,
    });
    await loadArkadeWalletSummary({
      scheduleAutoClaim: false,
      scheduleAutoSettle: false,
    })
      .then((summary) => {
        logArkadeWalletSignTrace("send_ark_balance_refreshed", {
          status: "ok",
          txid: txid || "n/a",
          available: summary.balanceAvailableSats,
          total: summary.balanceTotalSats,
          expected_next: "ui_reads_new_summary",
        });
      })
      .catch((error: unknown) => {
        logArkadeWalletSignTrace("send_ark_balance_refreshed", {
          status: "failed",
          txid: txid || "n/a",
          err: truncateForLog(errMsg(error, "unknown"), 160),
          expected_next: "ui_can_manual_refresh",
        });
      });

    return txid;
  } catch (error: unknown) {
    logArkadeWalletSignTrace("send_ark_result", {
      status: "failed",
      sats,
      dur_ms: Date.now() - startedAtMs,
      err: truncateForLog(errMsg(error, "unknown"), 180),
      expected_next: "ui_shows_error",
    });
    emitTrace({
      atMs: Date.now(),
      op: "send_ark",
      status: "failed",
      detail: `sats=${sats} durMs=${Date.now() - startedAtMs} err=${truncateForLog(errMsg(error, "unknown"), 180)}`,
    });
    throw error;
  } finally {
    releaseBackgroundTime();
  }
}

/**
 * Fund an Arkade Intents covenant lockup and return the EXACT created VTXO
 * outpoint {txid, vout}. The v2 `arkade_intents_fund` action requires the exact
 * outpoint, not just the txid: the server verifies it against the Arkade
 * indexer (the funding VTXO's script must rebuild the covenant lockup and its
 * amount must equal the covenant amount), so guessing vout:0 would strand the
 * funds. We send to the lockup address, then resolve the created VTXO by
 * querying the indexer for the lockup's own script and matching the funding
 * txid — the vout is whatever index the send actually produced.
 */
/** Read ahead what an Arkade send waits for, while something else runs (the
 *  server commit): the node's info. Read-only and never throws. */
export function warmArkadeSend(): void {
  void getRecentArkNodeInfo(arkadeServerConfigService.getArkadeNodeUrl().replace(/\/+$/, "")).catch(
    () => {},
  );
  // The wallet's coins are synced with the indexer now (about a second), and
  // the send right after reuses that sync (see SEND_COIN_SYNC_REUSE_MS).
  const startedAt = Date.now();
  const synced = paymentTimed("coin sync ahead (during commit)", async () => {
    const wallet = await getOrCreateWallet();
    const manager = await wallet.getContractManager();
    await manager.getContractsWithVtxos();
  });
  synced.catch(() => {});
  coinSyncAhead = { startedAt, synced };
}

/** How long a coin sync made ahead (warmArkadeSend) may serve the send that
 *  follows it. Coins this wallet is spending or locking are excluded by the
 *  SDK either way; a coin spent elsewhere meanwhile makes the Arkade server
 *  refuse the send, so nothing can be spent twice. */
const SEND_COIN_SYNC_REUSE_MS = 20_000;
let coinSyncAhead: { startedAt: number; synced: Promise<void> } | null = null;

/** Run `send` reusing the coin sync made ahead, when there is a fresh one;
 *  otherwise exactly as before (the SDK syncs inside the send). The reuse
 *  window is open only for this send. */
async function withCoinSyncAhead<T>(
  wallet: Awaited<ReturnType<typeof getOrCreateWallet>>,
  send: () => Promise<T>,
): Promise<T> {
  const ahead = coinSyncAhead;
  coinSyncAhead = null;
  if (!ahead || Date.now() - ahead.startedAt > SEND_COIN_SYNC_REUSE_MS) return send();
  const ready = await paymentTimed("coin sync ahead ready", () =>
    ahead.synced.then(
      () => true,
      () => false,
    ),
  );
  if (!ready) return send();
  const manager = await paymentTimed("contract manager", () => wallet.getContractManager());
  manager.setVtxoSyncMaxAge(SEND_COIN_SYNC_REUSE_MS);
  try {
    return await send();
  } finally {
    manager.setVtxoSyncMaxAge(0);
  }
}

export async function fundArkadeIntentsOutpoint(params: {
  lockupAddress: string;
  amountSats: number;
  fundingTxid?: string;
  reconcileOnly?: boolean;
  /** Forwarded to sendArkadeToArk: fires after its preflight and approval,
   * immediately before the covenant is funded. Never fires on reconcileOnly. */
  onBeforeBroadcast?: () => void | Promise<void>;
}): Promise<{ arkTxid: string; outpoint: { txid: string; vout: number } }> {
  const lockupAddress = String(params.lockupAddress || "").trim();
  if (!lockupAddress) throw new Error("arkade_intents_fund lockup address is required");
  const amountSats = Math.trunc(Number(params.amountSats));
  if (!Number.isSafeInteger(amountSats) || amountSats <= 0) {
    throw new Error("arkade_intents_fund amountSats must be a positive integer");
  }

  const arkTxid =
    params.fundingTxid ||
    (params.reconcileOnly
      ? ""
      : await sendArkadeToArk({
          address: lockupAddress,
          amountSats,
          onBeforeBroadcast: params.onBeforeBroadcast,
        }));
  if (arkTxid && !/^[0-9a-f]{64}$/.test(arkTxid)) {
    throw new Error(`arkade_intents_fund produced a non-canonical txid: ${arkTxid}`);
  }

  // Resolve the exact created outpoint from the indexer by the lockup's own
  // script. The wallet exposes the same indexerProvider the recovery probe uses.
  const wallet = (await getOrCreateWallet()) as unknown as {
    indexerProvider?: {
      getVtxos: (opts: { scripts: string[] }) => Promise<{
        // The indexer normalizes VTXOs to TOP-LEVEL txid / vout / value — the
        // same shape SwapKitArkadeVhtlcService and arkade/internal/vtxoFormat
        // consume. (NOT the nested `outpoint`/`amount` PSBT-input shape.)
        vtxos?: Array<{ txid?: string; vout?: number; value?: string | number }>;
      }>;
    };
  };
  const indexer = wallet.indexerProvider;
  if (!indexer || typeof indexer.getVtxos !== "function") {
    throw new Error("arkade_intents_fund cannot resolve its outpoint: indexer unavailable");
  }
  const lockupScriptHex = bytesToHex(ArkAddress.decode(lockupAddress).pkScript);
  // The indexer can lag the send that just returned: the transaction is
  // accepted, but its output is not listed at the lockup script yet. One read
  // straight after the broadcast then reported a funded send as failed
  // (swapkit #418). So an output that is not visible yet is read again for a
  // bounded time. Nothing here sends: the funding happened once, above, and
  // every retry only reads the indexer. A read that finds MORE than one match
  // is ambiguous and fails at once; waiting cannot make it unambiguous.
  let lastSeen = 0;
  for (let attempt = 0; ; attempt += 1) {
    let vtxos: Array<{ txid?: string; vout?: number; value?: string | number }> | null = null;
    try {
      const res = await paymentTimed("arkade find funded output", () =>
        indexer.getVtxos({ scripts: [lockupScriptHex] }),
      );
      vtxos = res.vtxos ?? [];
    } catch (error) {
      if (attempt >= FUND_OUTPOINT_READ_DELAYS_MS.length) throw error;
    }
    if (vtxos) {
      lastSeen = vtxos.length;
      const candidates = vtxos.filter(
        (v) => (!arkTxid || String(v.txid || "") === arkTxid) && Number(v.value) === amountSats,
      );
      if (candidates.length > 1) {
        throw new Error(
          `arkade_intents_fund could not confirm the created outpoint at the lockup script: ${candidates.length} matching outputs`,
        );
      }
      const created = candidates[0];
      if (created && Number.isSafeInteger(Number(created.vout))) {
        return {
          arkTxid: String(created.txid),
          outpoint: { txid: String(created.txid), vout: Number(created.vout) },
        };
      }
    }
    const delay = FUND_OUTPOINT_READ_DELAYS_MS[attempt];
    if (delay === undefined) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new Error(
    `arkade_intents_fund could not confirm the created outpoint at the lockup script: not listed after ${FUND_OUTPOINT_READ_DELAYS_MS.length + 1} reads (${lastSeen} outputs at the script${arkTxid ? ", funding sent" : ""})`,
  );
}

/** Waits between indexer reads for a just-funded lockup output: about 14 s
 *  in all, well inside the funding deadline the server gives the action. */
export const FUND_OUTPOINT_READ_DELAYS_MS = [500, 1_000, 2_000, 4_000, 6_500] as const;
