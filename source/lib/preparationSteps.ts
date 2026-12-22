// Where a review's preparation is, in release builds too (#2028).
//
// A review prepares its order while it is read, and the payment timing lines
// (lib/paymentTiming.ts) are dev-only, so a review stuck on "Preparing…" in a
// release build said nothing about the step it was waiting on. One log line
// per step, the step's name only: no amounts, addresses or order ids. The last
// step is what the review's preparation deadline reports.
import { LOG_EMOJI, logWithId } from "./OperationLogUtils";

const SOURCE = "lib/preparationSteps.ts";

let last: { step: string; at: number } | null = null;

/** A short token only, so nothing but a step name can reach the log. */
const stepToken = (step: string): string =>
  /^[A-Za-z0-9_.:-]{1,64}$/.test(step) ? step : "unnamed";

/** A preparation reached `step` (a fixed name such as "commit"). */
export function markPreparationStep(step: string): void {
  const name = stepToken(step);
  const now = Date.now();
  const since = last ? now - last.at : 0;
  last = { step: name, at: now };
  logWithId(`${LOG_EMOJI.timing} Swap.prepare`, `step ${name} +${since}ms`, undefined, {
    context: "user",
    event: "FLOW",
    action: "prepare",
    source: `${SOURCE}#markPreparationStep`,
  });
}

/** The last step a preparation reached, and how long ago. */
export function lastPreparationStep(): { step: string; agoMs: number } | null {
  return last ? { step: last.step, agoMs: Date.now() - last.at } : null;
}
