// Base stable ⇄ Base stable over SwapKit v2. One quote/commit; the wallet
// signs exactly the bound Base transaction(s) the commit returns (LI.FI-style
// execute_evm_call or a CoW sign_typed_data — the dispatcher decides by kind).
//
// The v1 service's client-side reconstruction (route ids, retry-on-stale-quote
// re-creates, CoW client bindings) is gone: the server owns routing and
// amounts, and the quote's exact deposit is what the user accepts. The one
// provider call the wallet makes itself is posting the CoW order it signed
// (SwapKitV2CowOrderPost), so the server never relays a user's order.
import { newOp, LOG_EMOJI } from "../../lib/OperationLogUtils";
import { getEthereumAddress } from "../../lib/secureKeyStorage";
import { isValidEvmAddress } from "../../lib/validation";
import { type SwapKitV2QuoteOption, quoteSwapKitV2 } from "./SwapKitV2Service";
import { commitAndTrackV2Order } from "./SwapKitV2CommitFlow";
import type { V2CommitConsent } from "./SwapKitV2CommitFlow";
import { readDirectSwapBalance } from "./SwapKitDirectEvmSwapService";
import { SourceBalanceShortError } from "./SwapSourceShort";
import {
  baseStableToken,
  type BaseStableAssetId,
  type DirectEvmSettleAssetId,
  directEvmSettleToken,
} from "./SwapKitStableAssets";
import { settleBindingForOrder } from "./SwapKitV2EvmRouteBinding";
import { standardEvmLoopOptions, SWAPKIT_V2_EVM_SOURCE_CAPABILITIES } from "./SwapKitV2Executors";

const SOURCE = "services/swapkit/SwapKitV2DirectEvmService.ts";
void SOURCE;

// The approval ceiling (the accepted deposit) lives in SwapKitV2ApprovalBounds so the resume rebuild can
// reproduce the identical ceiling without importing this service.
export { approvalCeiling } from "./SwapKitV2ApprovalBounds";

// Quotes are usable for a bounded window; past it the user re-quotes.
const DIRECT_QUOTE_TTL_MS = 90_000;

export type V2DirectEvmQuote = {
  optionId: string;
  /** Server quoteId of this option; the commit sends it back verbatim. */
  quoteId?: string;
  from: BaseStableAssetId;
  to: DirectEvmSettleAssetId;
  /** Deposit actually priced (never more than the live balance). */
  sendAmount: number;
  receiveAmount: number;
  rate: number;
  provider: string | null;
  settleTarget: string;
  owner: string;
  /** Set when the recipient must receive exactly this (a payment request):
   * the order is committed on the settle side for that amount. */
  exactReceive?: number;
  etaSeconds?: number;
  quotedAt: number;
  expiresAt: number;
};

/**
 * Price the pair without creating anything. The live balance is read first
 * (the one thing that can have moved since the screen loaded): less than asked
 * throws SourceBalanceShortError with the real amount, never a smaller quote.
 * Below one base unit returns [] (nothing worth swapping).
 */
export async function quoteV2DirectEvmSwaps(params: {
  from: BaseStableAssetId;
  to: DirectEvmSettleAssetId;
  amount: number;
  settleTarget?: string;
  /** Receive exactly this many of `to` (settle side); `amount` is then ignored. */
  exactReceive?: number;
}): Promise<V2DirectEvmQuote[]> {
  const source = baseStableToken(params.from);
  // Another network's stable needs someone else's address to pay.
  const target = directEvmSettleToken(params.to, Boolean(params.settleTarget?.trim()));
  if (source.asset === target.asset) throw new Error("A swap needs two different assets.");
  if (!Number.isFinite(params.amount) || params.amount <= 0) {
    throw new Error(`${source.symbol}→${target.symbol} swap requires a positive amount.`);
  }
  const eoa = await getEthereumAddress();
  if (!eoa || !isValidEvmAddress(eoa)) throw new Error("Ethereum wallet address not available.");
  const settleTarget = params.settleTarget?.trim() || eoa;

  const exact = params.exactReceive;
  let requested = exact ?? 0;
  if (exact === undefined) {
    // Compared in base units. Less onchain than asked is a distinct answer,
    // never a smaller quote: the price must match the amount shown (#2194).
    const scale = 10 ** source.decimals;
    const askedUnits = Math.round(params.amount * scale);
    if (askedUnits < 1) return [];
    const balance = await readDirectSwapBalance(source, eoa);
    const heldUnits = Math.floor(Math.round(balance * scale * 100) / 100);
    if (heldUnits < askedUnits) throw new SourceBalanceShortError(Math.max(0, heldUnits) / scale);
    requested = askedUnits / scale;
  }

  const response = await quoteSwapKitV2({
    from: source.asset,
    to: target.asset,
    amount: String(requested),
    side: exact === undefined ? "deposit" : "settle",
    owner: eoa,
    settleTarget,
    refundAddress: eoa,
    capabilities: SWAPKIT_V2_EVM_SOURCE_CAPABILITIES,
    signerClass: { evm: "eoa" },
  });
  const quotedAt = Date.now();
  return (response.options ?? []).flatMap((option: SwapKitV2QuoteOption) => {
    const send = Number(option.depositAmount);
    const receive = Number(option.settleAmount);
    // An option with no usable settlement is NOT an option. Coercing it to 0
    // marked it executable and committed `minimumSettleAmount: "0"` — consent
    // to receive nothing for a real spend. Drop it instead; `unavailable[]`
    // already carries the reason the server could not price it.
    if (!Number.isFinite(receive) || receive <= 0) return [];
    // Same for the deposit: the server's term or no option, never the amount
    // that was asked for standing in for one it did not price.
    if (!Number.isFinite(send) || send <= 0) return [];
    // A payment request is met exactly or not at all: an option settling
    // more or less than asked is not one.
    if (exact !== undefined && receive !== exact) return [];
    return [
      {
        optionId: option.optionId,
        ...(option.quoteId ? { quoteId: option.quoteId } : {}),
        from: params.from,
        to: params.to,
        sendAmount: send,
        receiveAmount: receive,
        rate: send > 0 ? receive / send : 0,
        provider: option.optionId.split(":")[0] || null,
        settleTarget,
        owner: eoa,
        ...(exact !== undefined ? { exactReceive: exact } : {}),
        ...(option.expectedSettlement?.p50Seconds
          ? { etaSeconds: Number(option.expectedSettlement.p50Seconds) }
          : {}),
        quotedAt,
        expiresAt: quotedAt + DIRECT_QUOTE_TTL_MS,
      },
    ];
  });
}

export type V2DirectEvmResult = {
  orderId: string;
  swappedAmount: number;
  quotedReceive: number;
};

/**
 * Commit the accepted quote and drive its bound actions in the background.
 * Fails closed on an expired quote — acting on it would execute against a
 * price the user saw for a market that has moved on.
 */
export async function executeV2DirectEvmSwap(params: {
  quote: V2DirectEvmQuote;
  /** "card" when the quote settles to the card account; "external" when it
   * pays someone else's address (a send). */
  destination?: "card" | "external";
  op?: { scope: string; action: string };
  onOrderId?: (orderId: string) => void;
  /** Prepared ahead of the user's confirmation (see V2CommitConsent). */
  consent?: V2CommitConsent;
}): Promise<V2DirectEvmResult> {
  const { quote } = params;
  const op = newOp(
    params.op?.scope ?? "SwapKitV2DirectEvm",
    params.op?.action ?? "executeV2DirectEvmSwap",
    LOG_EMOJI.bitcoin,
  );
  try {
    if (Date.now() > quote.expiresAt) {
      throw new Error("The quote has expired. Check the price again.");
    }
    const source = baseStableToken(quote.from);
    const target = directEvmSettleToken(quote.to, params.destination === "external");
    // Base stable↔stable: the LI.FI route can carry an approval-bearing
    // execute_evm_call. Bound the allowance to the accepted deposit (the
    // server approves exactly that) and restrict EVM calls to the source chain, else the
    // signer rejects the approval and the route cannot progress (#6).
    const loopOptions = standardEvmLoopOptions(
      source.chainId,
      quote.sendAmount,
      source.decimals,
      source.token,
      settleBindingForOrder({
        to: target.asset,
        settleTarget: quote.settleTarget,
      }),
    );

    const { orderId } = await commitAndTrackV2Order({
      flow: "direct_evm",
      owner: quote.owner,
      from: source.asset,
      to: target.asset,
      // The request the quote was made for: a payment request is committed
      // on the settle side, for exactly what the recipient must receive.
      amount: String(quote.exactReceive ?? quote.sendAmount),
      side: quote.exactReceive === undefined ? "deposit" : "settle",
      settleTarget: quote.settleTarget,
      refundAddress: quote.owner,
      acceptedDepositAmount: String(quote.sendAmount),
      minimumSettleAmount: String(quote.receiveAmount),
      capabilities: SWAPKIT_V2_EVM_SOURCE_CAPABILITIES,
      optionId: quote.optionId,
      ...(quote.quoteId ? { quoteId: quote.quoteId } : {}),
      executorSpec: {
        flow: "standard_evm",
        chainId: source.chainId,
        tokenDecimals: source.decimals,
        sourceToken: source.token,
        acceptedDeposit: String(quote.sendAmount),
      },
      loopOptions,
      onOrderId: params.onOrderId,
      ...(params.consent ? { consent: params.consent } : {}),
      // A stable→stable swap moves money on BOTH rails at once, so both must
      // show it in flight: an `out` debit on the source rail and an `in` credit
      // on the destination rail. Same orderId, distinct direction — the store
      // keeps them as two rows, and the tracker's clear-by-orderId removes both.
      own: {
        evm: quote.owner,
        card: params.destination === "card" ? quote.settleTarget : null,
      },
      moveAmounts: { sendAmount: quote.sendAmount, receiveAmount: quote.receiveAmount },
      // Stored on the order row: at terminal it is what keeps a card-bound
      // swap's receive leg off the wallet balance.
      ...(params.destination === "card" ? { destination: "card" as const } : {}),
      ...(params.destination === "card"
        ? { cardPocket: target.asset === "USDC_BASE" ? ("USD" as const) : ("EUR" as const) }
        : {}),
      pendingRow: (id) => [
        {
          event: "wallet:pendingTransfer",
          payload: {
            amountFiat: quote.sendAmount,
            fiat: source.asset === "USDC_BASE" ? "USD" : "EUR",
            direction: "out",
            txHash: null,
            orderId: id,
            source: "swapkit",
            createdAt: new Date().toISOString(),
          },
        },
        // Nothing arrives on this wallet when it pays someone else.
        ...(params.destination === "external"
          ? []
          : [
              {
                event: "wallet:pendingTransfer",
                payload: {
                  amountFiat: quote.receiveAmount,
                  fiat: target.asset === "USDC_BASE" ? "USD" : "EUR",
                  direction: "in",
                  txHash: null,
                  orderId: id,
                  source: "swapkit",
                  createdAt: new Date().toISOString(),
                },
              },
            ]),
      ],
    });

    op.log("v2 direct swap committed", { orderId: `${orderId}`, optionId: quote.optionId });
    op.end("Executed");
    return { orderId, swappedAmount: quote.sendAmount, quotedReceive: quote.receiveAmount };
  } catch (e) {
    op.error("execute failed", e instanceof Error ? e.message : String(e));
    op.end("ERR");
    throw e;
  }
}
