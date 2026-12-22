// The Move review's preparation deadline (#2028).
//
// A review prepares its swap while it is read: the quote is committed, the
// order's first action is built and the passkey challenge waits for the tap.
// Each of those steps waits on a network, and with no deadline a step that
// never answered left the review on "Preparing…" for good. This bounds the
// wait from the start of the preparation to the moment the review can be
// confirmed. It only ever lets go of a preparation the user has NOT confirmed:
// nothing of it was sent, so it may be cancelled and tried again.
import { type ReviewConsent, type ReviewConsentState } from "../../services/auth/reviewConsent";
import { lastPreparationStep } from "../../lib/preparationSteps";
import { moveFailureContext } from "./moveFailureContext";

/** The longest a review is "Preparing…" before it lets go and offers to try
 * again: nothing was confirmed, so nothing was sent. */
export const PREPARE_DEADLINE_MS = 45_000;

/** Ready, confirmed or ended: the deadline no longer has anything to bound. */
const settled = (state: ReviewConsentState): boolean =>
  state.ready || state.confirmed || state.ended;

/**
 * Watch one armed preparation. `onExpired` runs once, only if the consent is
 * still unready, unconfirmed and current when the deadline passes; the caller
 * cancels what was prepared. Returns the stop for a review that let go first.
 */
export function watchPreparationDeadline(opts: {
  consent: ReviewConsent;
  /** Still the review's armed preparation, and not signed. */
  stillCurrent: () => boolean;
  onExpired: (last: { step: string; agoMs: number } | null) => void;
  ms?: number;
}): () => void {
  const { consent } = opts;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let off: (() => void) | null = null;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    off?.();
    off = null;
  };
  if (settled(consent.state())) return stop;
  off = consent.subscribe(() => {
    if (settled(consent.state())) stop();
  });
  timer = setTimeout(() => {
    timer = null;
    const live = opts.stillCurrent() && !settled(consent.state());
    stop();
    if (live) opts.onExpired(lastPreparationStep());
  }, opts.ms ?? PREPARE_DEADLINE_MS);
  return stop;
}

/** The support line for a preparation that ran out of time: route, phase and
 * the last step it reached, never an amount, address or order id. */
export function preparationTimeoutDetail(
  quote: { engine: string; from: string; to: string } | null,
  last: { step: string; agoMs: number } | null,
  waitedMs = PREPARE_DEADLINE_MS,
): string {
  return [
    quote ? moveFailureContext(quote, null) : "phase=pre-handoff",
    `step=${last?.step ?? "none"}`,
    `stepAgoMs=${last?.agoMs ?? 0}`,
    `waitedMs=${waitedMs}`,
  ].join(" ");
}
