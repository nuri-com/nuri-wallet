// services/swapkit/stableAutoSwap.ts
// Swaps money in the other stable into the cash currency with no screen: the
// best runnable price for the whole amount, settled at the wallet's own
// address, booked like a move the user accepted (the pending rows and the
// status pill carry it). The wallet key signs it; on iPhone, Android and the
// web app alike it is unlocked with the app, so nothing asks again.
// Below the providers' minimum there is no price: nothing happens, and the
// money waits until more arrives.
import { errMsg } from "../../lib/errorMessage";
import { reportErrorToSupport } from "../../lib/support/reportErrorToSupport";
import { executeSwap, quoteSwap, type SwapAssetId } from "./SwapContract";
import { noteV2MoveBaseline } from "./SwapKitV2MoveAccounting";
import { noteV2MoveCommitted } from "./SwapKitV2MoveStatus";

export type StableAutoSwapOutcome = "swapped" | "below-minimum" | "no-route" | "failed";

export async function autoSwapStable(request: {
  from: SwapAssetId;
  to: SwapAssetId;
  amount: number;
}): Promise<StableAutoSwapOutcome> {
  let quotes: Awaited<ReturnType<typeof quoteSwap>>;
  try {
    quotes = await quoteSwap(request);
  } catch (error) {
    return /minimum/i.test(errMsg(error)) ? "below-minimum" : "no-route";
  }
  const accepted = quotes.find((quote) => quote.executable);
  if (!accepted) return "no-route";
  try {
    await executeSwap(accepted, {
      onOrderId: (orderId) => {
        noteV2MoveBaseline({
          orderId,
          from: accepted.from,
          to: accepted.to,
          sendAmount: accepted.sendAmount,
          receiveAmount: accepted.receiveAmount,
        });
        noteV2MoveCommitted({ orderId, from: accepted.from, to: accepted.to });
      },
    });
    return "swapped";
  } catch (error) {
    void reportErrorToSupport({ error, userMessage: "Cash currency swap failed" }).catch(() => {});
    return "failed";
  }
}
