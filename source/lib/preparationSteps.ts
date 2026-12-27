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

export type PreflightTimingDetail = {
  /** Which attempt this was, counting from 1. */
  attempt?: number;
  /** `retry` means the step failed and is about to run again; the last attempt
   * of a refused call reports `failed`. */
  outcome: "ok" | "retry" | "failed";
};

/** How long one sub-step of a preparation took. Unlike markPreparationStep this
 * does NOT move the current preparation step: a sub-step is a part of the step
 * the review is on, and a deadline report must keep naming that step. One
 * line per sub-step with its name and duration only — no amounts, addresses or
 * order ids — so a release-build support dump can name where the time went
 * (#2218: 7.8 s of "Preparing" sat in an unnamed EVM preflight). */
export function logPreflightTiming(
  name: string,
  ms: number,
  detail: PreflightTimingDetail = { outcome: "ok" },
): void {
  const step = stepToken(name);
  const duration = Math.max(0, Math.round(ms));
  const suffix = detail.attempt
    ? ` attempt ${detail.attempt} ${detail.outcome}`
    : ` ${detail.outcome}`;
  logWithId(
    `${LOG_EMOJI.timing} Swap.prepare`,
    `preflight ${step} ${duration}ms${suffix}`,
    undefined,
    {
      context: "user",
      event: "FLOW",
      action: "prepare",
      source: `${SOURCE}#logPreflightTiming`,
    },
  );
}

/** The last step a preparation reached, and how long ago. */
export function lastPreparationStep(): { step: string; agoMs: number } | null {
  return last ? { step: last.step, agoMs: Date.now() - last.at } : null;
}

// Broadcast timing in release builds (#2221).
//
// A swap's EVM action had no timestamp between the review's tap and the
// evidence submit, so a support dump could not say whether ~6 s went to the
// broadcast or to the server accepting it. The dev-only payment timing
// (lib/paymentTiming.ts) has these marks; a release dump does not. Like
// markPreparationStep this logs a step name only — no amounts, addresses or
// order ids — and it does NOT move the current preparation step. The line's
// own `t=` is the time of day, so a dump lines these up with its network lines.
const BROADCAST_SOURCE = `${SOURCE}#logBroadcastTiming`;

/** A point in an action's broadcast, in release builds too: "tap" (the review
 * confirmed), "hash" (the transaction is on the network), "submit_start",
 * "submit_end". `sinceMs` adds how long the step took, counted from then —
 * the same "+Nms" shape as markPreparationStep. */
export function logBroadcastTiming(name: string, sinceMs?: number): void {
  const took = sinceMs === undefined ? "" : ` +${Math.max(0, Date.now() - sinceMs)}ms`;
  logWithId(`${LOG_EMOJI.timing} Swap.broadcast`, `step ${stepToken(name)}${took}`, undefined, {
    context: "user",
    event: "FLOW",
    action: "broadcast",
    source: BROADCAST_SOURCE,
  });
}
