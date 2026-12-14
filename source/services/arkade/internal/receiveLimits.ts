// What the Lightning receive corridor will actually quote.
//
// These are not our policy: they are the solver card's bounds moved inward by
// the margins probed live against the 500..50000 sat, 30 bps card, where 501
// was refused (502 minted) and the fee lands on top of the cap (49830 was the
// highest amount that minted):
//   floor   = card min + 5
//   ceiling = card max - fee at the cap - 20
// server-arkade-v4 derives them from the solver's live card and serves them at
// /arkade/lightning/limits (lightningLimitsStore). There is no fallback: with
// no live card, receive is unavailable.
//
// Enforcing them in the wallet turns a useless "HTTP 400" from the payer's
// wallet into a bound the user can see BEFORE they hand out an invoice.
import { getArkadeLightningLimits } from "./lightningLimitsStore";

export type ReceiveAmountProblem = "below_min" | "above_max" | "unavailable" | null;

/**
 * Why this amount cannot be invoiced, or null when it can. "unavailable" when
 * the server has not answered yet or reports no live solver card.
 */
export function checkReceiveAmountSats(sats: number): ReceiveAmountProblem {
  const receive = getArkadeLightningLimits().receive;
  if (!receive) return "unavailable";
  if (Number.isNaN(sats)) return "below_min";
  if (!Number.isFinite(sats)) return sats > 0 ? "above_max" : "below_min";
  if (sats <= 0) return "below_min";
  const whole = Math.trunc(sats);
  if (whole < receive.minSats) return "below_min";
  if (whole > receive.maxSats) return "above_max";
  return null;
}

export function isReceivableAmountSats(sats: number): boolean {
  return checkReceiveAmountSats(sats) === null;
}

/**
 * Thrown when an amount cannot be invoiced, so a caller can tell this apart
 * from a network or solver failure and show the bound rather than "try again".
 */
export class ArkadeReceiveAmountError extends Error {
  readonly problem: Exclude<ReceiveAmountProblem, null>;
  readonly amountSats: number;
  /** Null when receive is unavailable. */
  readonly minSats: number | null;
  readonly maxSats: number | null;

  constructor(problem: Exclude<ReceiveAmountProblem, null>, amountSats: number) {
    const receive = getArkadeLightningLimits().receive;
    const minSats = receive?.minSats ?? null;
    const maxSats = receive?.maxSats ?? null;
    super(
      problem === "unavailable"
        ? "Lightning receive is unavailable right now"
        : problem === "below_min"
          ? `amount_sats ${amountSats} is below the corridor minimum of ${minSats}`
          : `amount_sats ${amountSats} is above the corridor maximum of ${maxSats}`,
    );
    this.minSats = minSats;
    this.maxSats = maxSats;
    this.name = "ArkadeReceiveAmountError";
    this.problem = problem;
    this.amountSats = amountSats;
  }
}
