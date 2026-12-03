// What the wallet is actually asked to pay for an order.
//
// A quote on the Arkade Intents route states the deposit as a ceiling: the
// invoice plus a fee allowance, because the solver only names its real ask
// once the order exists. The funding action then carries that ask, and it is
// the figure that leaves the wallet (the executor refuses one above the
// ceiling). A review that prepared its order shows this instead of the
// ceiling: what is shown is what leaves.
import type { SwapKitV2OrderView } from "./SwapKitV2Service";

export function v2OrderFundingSats(view: SwapKitV2OrderView | null | undefined): number | null {
  for (const action of view?.actions ?? []) {
    if (action.kind !== "arkade_intents_fund") continue;
    const sats = Number((action.request as { amountSats?: unknown } | undefined)?.amountSats);
    if (Number.isSafeInteger(sats) && sats > 0) return sats;
  }
  return null;
}
