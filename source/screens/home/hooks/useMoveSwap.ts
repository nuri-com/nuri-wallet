// The Move sheet's swap, from price to acceptance to execution.
//
// It is a hook rather than sheet state because the ORDER of the two calls is
// the safety property, not a detail of the screen: `requestQuotes` prices and
// creates nothing, so it may run as often as the user likes, and only
// `confirm` — the user accepting one of those prices — is allowed to move
// money. Every pair goes through the same two steps, so no direction can grow
// a shortcut past the confirmation.
//
// Which pairs work is not written down anywhere here: a pair is routable when
// `quoteSwap` answers with an executable quote for it, and not otherwise.
import { useCallback, useRef, useState } from "react";
import { errMsg } from "../../../lib/errorMessage";
import { reportErrorToSupport } from "../../../lib/support/reportErrorToSupport";
import { isUserCancelledAuth } from "../../../lib/support/isUserCancelledAuth";
import {
  bitcoinBalanceStore,
  OUTGOING_ARKADE_SEND_HOLD_TTL_MS,
} from "../../../services/bitcoin/BitcoinBalanceStore";
import { BTC_ARKADE_ASSET } from "../../../services/swapkit/SwapKitStableAssets";
import {
  executeSwap,
  quoteSwap,
  type SwapAssetId,
  type SwapExecution,
  type SwapQuote,
} from "../../../services/swapkit/SwapContract";
import { noteV2MoveBaseline } from "../../../services/swapkit/SwapKitV2MoveAccounting";
import { noteV2MoveCommitted } from "../../../services/swapkit/SwapKitV2MoveStatus";
import { shortSourceBalance } from "../../../services/swapkit/SwapSourceShort";
import { spendsArkadeBalance } from "../moveBookkeeping";
import { moveFailureContext } from "../moveFailureContext";
import { isTransientBitcoinNetworkError } from "../../../services/bitcoin/bitcoinNetworkError";

export type MoveSwapRequest = {
  from: SwapAssetId;
  to: SwapAssetId;
  amount: number;
  /** Which bitcoin wallet pays; the two rails share one asset id. */
  sendSource?: "arkade" | "onchain";
  /** Where the receive side settles, when the rail names its own address. */
  settleTarget?: string;
  loadBoardingAddress?: () => Promise<string | null | undefined>;
  /** Which of the app's own balances that address IS, when it is one of them;
   * "external" when it is someone else's (a send that swaps on the way). */
  destination?: "card" | "external";
  /** A payment request: the destination receives exactly this (its own unit). */
  exactReceive?: number;
};

/** Which fullscreen wait the sheet is showing, if any. Pricing only: accepting
 * a quote closes the sheet, so there is no post-acceptance wait to show. */
export type MoveSwapBusy = "quoting";

/**
 * What a finished move hands back. The destination rail's bookkeeping lives
 * with the caller — only it knows which rail was chosen — and it cannot do that
 * from a bare "done": it needs what was bought and which order bought it.
 * `execution` is null for a swap that failed AFTER paying, where the durable
 * tracker owns the outcome and no result exists yet.
 */
export type MoveSwapExecuted = {
  quote: SwapQuote;
  execution: SwapExecution | null;
  /** The "Save as contact" attempt the swap was accepted with (SaveContactOffer). */
  saveToken?: number;
};

/** A funded order for the same pair is still running: the server's refusal is
 * a normal state, not a failure (#2318). */
export function isOrderInFlightRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "order_in_flight" || /order_in_flight|already in flight/i.test(errMsg(error));
}

/**
 * The server refused the commit because the accepted price no longer holds —
 * its re-quote fell outside the bounds the user accepted, or the accepted
 * option is gone. Nothing was created or signed, so this is not a failure to
 * report: the answer is simply a fresh price to accept again.
 */
export function isPriceMovedRefusal(error: unknown): boolean {
  const message = errMsg(error);
  return (
    /commit re-quote: .*(below minimumSettleAmount|exceeds acceptedDepositAmount)/i.test(message) ||
    /is not among the current quote options/i.test(message) ||
    // The server commits the exact option that was accepted and no longer
    // re-prices; an accepted option past its validity comes back as expired.
    /quote[_ ]expired/i.test(message) ||
    // The client's own check of the accepted price's validity (executeSwap).
    /quote has expired/i.test(message)
  );
}

export function useMoveSwap(options: {
  onExecuted: (result: MoveSwapExecuted) => void;
  /** Fires when the accepted price moved before the commit: nothing was
   * created, and fresh prices for the same move are being requested. The
   * sheet restores the move so the user can accept the new price. */
  onRequote?: (request: MoveSwapRequest) => void;
  /** Fires on a failure before any order reached this device (nothing moved),
   * after the support report is on its way: a review still up closes. */
  onFailure?: () => void;
  /** Fires instead of the support report when a pre-handoff failure is one
   * asking again may fix (the Bitcoin network did not answer, #2156; a funded
   * order for the same pair is still running, #2318). Nothing moved; the prices
   * stay, and the sheet offers to try again. */
  onRetryable?: (reason: "bitcoin_network" | "order_in_flight") => void;
}) {
  const { onExecuted, onRequote, onFailure, onRetryable } = options;
  const [quotes, setQuotes] = useState<SwapQuote[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<MoveSwapBusy | null>(null);
  // The pair was priced and nothing runnable came back. Carried on the button,
  // never as an error line.
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [noRoute, setNoRoute] = useState(false);
  // The actionable version of `noRoute`, when the contract named a bound the
  // user can meet. Null means the generic "no route right now".
  const [noRouteReason, setNoRouteReason] = useState<string | null>(null);
  // The source holds less onchain than asked: what it really holds, for the
  // user to pick deliberately. Never priced for less on its own (#2194).
  const [shortOf, setShortOf] = useState<number | null>(null);
  // What the last prices were for, so a moved price can be asked again for
  // the same move without the sheet having to hand it over a second time.
  const lastRequestRef = useRef<MoveSwapRequest | null>(null);
  const failedQuoteIdRef = useRef<string | null>(null);

  const reset = useCallback(() => {
    setQuotes(null);
    setSelectedId(null);
    setQuoteFailed(false);
    setNoRoute(false);
    setShortOf(null);
  }, []);

  const requestQuotes = useCallback(async (request: MoveSwapRequest) => {
    lastRequestRef.current = request;
    setQuoteFailed(false);
    setNoRoute(false);
    setNoRouteReason(null);
    setShortOf(null);
    setBusy("quoting");
    try {
      const { loadBoardingAddress, ...pair } = request;
      // A cold wallet may still be loading when Review is tapped. Join that
      // load only for the explicitly selected boarding rail.
      if (loadBoardingAddress && !pair.settleTarget && pair.to === "BTC" && !pair.destination) {
        const address = await loadBoardingAddress();
        if (!address) throw new Error("Boarding address unavailable");
        pair.settleTarget = address;
      }
      const priced = await quoteSwap(pair);
      // Ranked best-first by the contract, runnable ones ahead of the rest, so
      // the head of the list is the offer to preselect.
      const preferred =
        priced.find((quote) => quote.executable && quote.id !== failedQuoteIdRef.current) ??
        priced.find((quote) => quote.executable);
      if (!preferred) {
        setQuotes(null);
        setSelectedId(null);
        setNoRoute(true);
        return;
      }
      setQuotes(priced);
      setSelectedId(preferred.id);
    } catch (error) {
      setQuotes(null);
      setSelectedId(null);
      const short = shortSourceBalance(error);
      if (short !== null) {
        setShortOf(short);
        return;
      }
      const message = errMsg(error);
      // A failed Bitcoin quote is retryable. Only a response without an
      // executable option establishes that no route was offered.
      if (request.to === "BTC" && !/minimum/i.test(message)) {
        setQuoteFailed(true);
        return;
      }
      setNoRoute(true);
      setNoRouteReason(/minimum/i.test(message) ? message : null);
    } finally {
      setBusy(null);
    }
  }, []);

  const selectQuote = useCallback((id: string) => setSelectedId(id), []);

  const confirm = useCallback(
    async (
      saveToken?: number,
      // The review prepares the order while it is being read: nothing is sent
      // and nothing shows until `given` resolves (the tap on its button).
      // Everything below that used to happen on accepting then happens at the
      // confirmation instead.
      prepared?: {
        given: () => Promise<void>;
        onOrderId?: (orderId: string) => void;
        /** The review let go of this preparation (closed, or it ran out of
         * time): no order is committed for it from here. */
        abandoned?: () => boolean;
        /** The reviewed total for an Arkade-funded deposit (#2347): what the
         * review showed leaves the Arkade balance, the exit's fees included. */
        maxDebitSats?: number | null;
      },
    ) => {
      const accepted = quotes?.find((quote) => quote.id === selectedId) ?? null;
      if (!accepted?.executable) return;
      // Bitcoin leaves this wallet before anything arrives, so the balance is
      // anchored at "what is showing minus what is going" BEFORE the payment: the
      // send emits its own refreshes while the swap runs, and arming afterwards
      // could subtract the same sats from an already-debited read.
      //
      // Only the rail that PAYS may be anchored: the anchor restates the arkade
      // balance, and the two bitcoin rails are one asset here. A move off the
      // legacy on-chain wallet leaves the arkade sats where they are — its own
      // rail is read from the chain, which shows the spend as soon as it is
      // broadcast, and the durable order carries the pending row meanwhile.
      const spendsArkade = spendsArkadeBalance(accepted);
      // Paid from the Arkade rail, the change settles with the send itself, so
      // the short send TTL applies. Funding an onchain deposit is a
      // collaborative exit, whose change waits for a round: the long default.
      const holdTtlMs = () =>
        accepted.from === BTC_ARKADE_ASSET ? OUTGOING_ARKADE_SEND_HOLD_TTL_MS : undefined;
      // A prepared order leaves the balance alone until it is confirmed.
      let balanceHeld = false;
      const holdBalance = () => {
        if (!spendsArkade || balanceHeld) return;
        balanceHeld = true;
        // An Arkade-funded deposit also takes the exit's fees: hold the total
        // the review showed, not just the deposit.
        bitcoinBalanceStore.holdArkadeOutgoingBalance(
          "move_swap",
          prepared?.maxDebitSats ?? accepted.sendAmount,
          holdTtlMs(),
        );
      };
      if (!prepared) holdBalance();

      // Accepting the price is the LAST thing the user does. The sheet closes on
      // the handoff — the moment an order exists — and the global move-status pill
      // carries it from there. Nothing after this point is worth holding a screen
      // for: every remaining step runs unattended, and the outcome reaches the
      // user through the pill, the pending rows and the balances either way.
      let handedOff = false;
      const handOff = (orderId: string) => {
        if (handedOff) return;
        handedOff = true;
        // What this move is about to do to which balances, captured against the
        // figures currently on screen. The terminal event applies both legs from
        // it, so the numbers move the instant the order completes rather than
        // when some later refetch catches up.
        // A send to someone else credits nothing here: only the source moves.
        const external = accepted.destination === "external";
        const settleTarget = external ? lastRequestRef.current?.settleTarget : undefined;
        noteV2MoveBaseline({
          orderId,
          from: accepted.from,
          to: external ? "" : accepted.to,
          sendAmount: accepted.sendAmount,
          receiveAmount: accepted.receiveAmount,
        });
        noteV2MoveCommitted({
          orderId,
          from: accepted.from,
          to: accepted.to,
          ...(settleTarget ? { settleTarget } : {}),
        });
        failedQuoteIdRef.current = null;
        reset();
        // The order id is what the home books a card credit against (and what
        // the card's settlement confirms or reverts). The rest of the execution
        // is not known yet: the funds may still be leaving.
        onExecuted({
          ...(saveToken != null ? { saveToken } : {}),
          quote: accepted,
          execution: {
            orderId,
            txHash: null,
            sentAmount: accepted.sendAmount,
            quotedReceive: accepted.receiveAmount,
          },
        });
      };

      try {
        const execution = await executeSwap(
          accepted,
          prepared
            ? {
                ...(prepared.maxDebitSats != null ? { maxDebitSats: prepared.maxDebitSats } : {}),
                ...(prepared.onOrderId ? { onOrderId: prepared.onOrderId } : {}),
                consent: {
                  given: prepared.given,
                  ...(prepared.abandoned ? { abandoned: prepared.abandoned } : {}),
                  onConfirmed: (orderId) => {
                    holdBalance();
                    handOff(orderId);
                  },
                },
              }
            : { onOrderId: handOff },
        );
        // Prepared: the order exists and waits for the review's button; the
        // hand-off is its confirmation, above.
        if (prepared && execution.orderId) return;
        // A fee-bearing rail debits more than it quotes, and the hold was armed
        // before the fee was known. Re-arm it at what actually left, or the
        // balance reads as spendable sats that are already gone. This still runs
        // after the sheet closed — the store is app-wide, not the sheet's.
        if (spendsArkade && execution.sentAmount > accepted.sendAmount) {
          bitcoinBalanceStore.holdArkadeOutgoingBalance(
            "move_swap",
            execution.sentAmount,
            holdTtlMs(),
          );
        }
        // An engine that settled without ever announcing an order id (no v2 order
        // to track) still has to release the sheet.
        if (execution.orderId) handOff(execution.orderId);
        else if (!handedOff) {
          handedOff = true;
          failedQuoteIdRef.current = null;
          reset();
          onExecuted({
            ...(saveToken != null ? { saveToken } : {}),
            quote: accepted,
            execution,
          });
        }
      } catch (error) {
        const postPayment = Boolean((error as { postPayment?: boolean })?.postPayment);
        // Same flag as isUnresolvedCommitOutcome (SwapKitV2CommitFlow).
        const unresolved = Boolean((error as { unresolved?: boolean })?.unresolved);
        console.warn(
          `[MoveSwap] swap failed engine=${accepted.engine} postPayment=${postPayment} unresolved=${unresolved}`,
        );
        // Already handed off: the order exists and the tracker owns it. Reporting
        // this on a sheet the user has left would be a second screen for a move
        // that is still in flight — the pill says what happened to it.
        if (handedOff) return;
        if (postPayment || unresolved) {
          // The funds already left (postPayment), or the server named an order
          // this device could not record yet (unresolved), which relaunch recovery
          // adopts and funds. Either way the durable row and its recovery own
          // this now: another price here could pay a second route. The Bitcoin
          // hold stays for the same reason.
          failedQuoteIdRef.current = null;
          reset();
          onExecuted({
            ...(saveToken != null ? { saveToken } : {}),
            quote: accepted,
            execution: null,
          });
          return;
        }
        // Pre-handoff: no order reached this device, so nothing was signed and
        // nothing moved — including a commit whose reply was lost. The failure
        // belongs here, with a fresh price to accept instead.
        if (spendsArkade && (balanceHeld || !prepared)) {
          bitcoinBalanceStore.revertArkadeOutgoingBalance("move_swap_failed");
        }
        // Cancelling the passkey prompt is a decision, not a fault: nothing moved,
        // the hold is already reverted above, and the sheet should return to the
        // amount the user was editing rather than raise a failure and open a
        // support chat about their own Cancel.
        if (isUserCancelledAuth(error)) {
          failedQuoteIdRef.current = null;
          return;
        }
        // The review already let go of this preparation and says so itself
        // (#2028): a late failure of it is no news to report.
        if (prepared?.abandoned?.()) {
          failedQuoteIdRef.current = null;
          console.warn(
            `[MoveSwap] abandoned preparation ended ${moveFailureContext(accepted, error)}`,
          );
          return;
        }
        // The price moved between accepting and committing: ask again and show
        // the new price. No error screen, no support report — nothing happened.
        const request = lastRequestRef.current;
        if (request && isPriceMovedRefusal(error)) {
          failedQuoteIdRef.current = null;
          onRequote?.(request);
          void requestQuotes(request);
          return;
        }
        // A funded order for this pair is still running (#2318): the server's
        // refusal is a normal state, not a failure. Neither a support report
        // nor closing the review — say so and keep the prices up.
        if (onRetryable && isOrderInFlightRefusal(error)) {
          console.warn(
            `[MoveSwap] pre-handoff retryable known=order_in_flight ${moveFailureContext(accepted, error)}`,
          );
          onRetryable("order_in_flight");
          return;
        }
        // The Bitcoin network did not answer (#2156): nothing was built or sent,
        // and the same move may well work in a moment. The prices stay and the
        // sheet offers to try again instead of opening the support chat.
        if (onRetryable && isTransientBitcoinNetworkError(error)) {
          failedQuoteIdRef.current = null;
          console.warn(
            `[MoveSwap] pre-handoff retryable known=bitcoin_network ${moveFailureContext(accepted, error)}`,
          );
          onRetryable("bitcoin_network");
          return;
        }
        // Kept so the next pricing of this move prefers another route.
        failedQuoteIdRef.current = accepted.id;
        reset();
        // No failure screen (#2008): nothing moved, and the support chat opens
        // with a plain report of this attempt, its context in the silent dump.
        const detail = moveFailureContext(accepted, error);
        console.warn(`[MoveSwap] pre-handoff failure ${detail}`);
        void reportErrorToSupport({
          error,
          userMessage:
            "I tried to exchange money between my accounts and it did not start. Nothing was sent.",
          detail,
        }).catch(() => {});
        onFailure?.();
      }
    },
    [quotes, selectedId, reset, onExecuted, onRequote, onFailure, onRetryable, requestQuotes],
  );

  // The same move priced again (an expired review): no failure, a fresh price.
  const requote = useCallback(() => {
    const request = lastRequestRef.current;
    if (!request) {
      reset();
      return;
    }
    void requestQuotes(request);
  }, [requestQuotes, reset]);

  return {
    quotes,
    selectedQuote: quotes?.find((quote) => quote.id === selectedId) ?? null,
    selectedId,
    busy,
    noRoute,
    quoteFailed,
    noRouteReason,
    shortOf,
    requestQuotes,
    selectQuote,
    confirm,
    requote,
    reset,
  };
}
