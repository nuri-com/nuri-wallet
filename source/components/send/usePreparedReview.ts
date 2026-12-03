// A review that prepares its payment while it is read, so that its button is
// the signature (see services/auth/reviewConsent.ts).
//
// While `active`, the payment is started against an armed consent: it runs up
// to its passkey (or, with none, up to its send) and waits there for the tap.
// Leaving the review cancels it. A preparation that ends with the review still
// up (it went stale, or the passkey was dismissed) is done again a couple of
// times, then `onGiveUp` steps the review back.
import { useEffect, useRef, useState } from "react";
import {
  type ReviewConsent,
  type ReviewConsentState,
  armReviewConsent,
} from "../../services/auth/reviewConsent";

/** How often a stale preparation is redone under one open review. */
const REDO_LIMIT = 2;
/** A sent payment closes its screen; give that a moment before redoing. */
const REDO_AFTER_MS = 300;

/**
 * Whether a preparation that ended with its review still up is done again.
 * Never once the user confirmed it: that payment ran (or failed) for real, and
 * preparing it again paid the same invoice a second and third time over, each
 * failing ("already in progress", "no ready funding action") and filing a
 * support report. Only one that ended unconfirmed (stale, passkey dismissed)
 * is redone, a bounded number of times.
 */
export function preparedReviewNext(
  state: Pick<ReviewConsentState, "confirmed">,
  redone: number,
): "leave" | "redo" | "give_up" {
  if (state.confirmed) return "leave";
  return redone + 1 > REDO_LIMIT ? "give_up" : "redo";
}

export function usePreparedReview(options: {
  /** The review is up and its payment can be confirmed. */
  active: boolean;
  /** What is reviewed (recipient, amount): a change prepares it afresh. */
  subject: string;
  /** Runs the payment against the consent; settles when it ended either way. */
  start: (consent: ReviewConsent) => Promise<void>;
  onGiveUp: () => void;
}): {
  consent: ReviewConsent | null;
  state: ReviewConsentState | null;
  /** Being prepared: the button is not tappable yet. */
  preparing: boolean;
  /** Confirmed with the tap: the button is its pending circle. */
  confirmed: boolean;
} {
  const { active, subject } = options;
  const [state, setState] = useState<ReviewConsentState | null>(null);
  const consentRef = useRef<ReviewConsent | null>(null);
  const redoneRef = useRef(0);
  const [redo, setRedo] = useState(0);
  // One payment at a time: a preparation that was just left is still stopping
  // (it holds the wallet's one outgoing approval), so the next waits for it.
  const runningRef = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(options);
  latest.current = options;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `redo` and `subject` only re-run it
  useEffect(() => {
    if (!active) {
      redoneRef.current = 0;
      return;
    }
    const armed = armReviewConsent();
    consentRef.current = armed;
    setState(armed.state());
    const off = armed.subscribe(() => {
      if (consentRef.current === armed) setState(armed.state());
    });
    let left = false;
    const run = runningRef.current.then(() => (left ? undefined : latest.current.start(armed)));
    runningRef.current = run.catch(() => {});
    void run
      .catch(() => {})
      .finally(() => {
        off();
        if (left || consentRef.current !== armed) return;
        // Confirmed: the screen's own success or failure handling takes it
        // from here (the review keeps its pending circle until then).
        const next = preparedReviewNext(armed.state(), redoneRef.current);
        if (next === "leave") return;
        setTimeout(() => {
          if (left || consentRef.current !== armed) return;
          // Its payment is over: nothing else may wait on this review's tap.
          armed.expire();
          consentRef.current = null;
          setState(null);
          redoneRef.current += 1;
          if (next === "give_up") latest.current.onGiveUp();
          else setRedo((n) => n + 1);
        }, REDO_AFTER_MS);
      });
    return () => {
      left = true;
      off();
      if (consentRef.current === armed) {
        consentRef.current = null;
        setState(null);
      }
      // Not confirmed: whatever was prepared stops here, nothing sent.
      armed.cancel();
    };
  }, [active, subject, redo]);

  return {
    consent: consentRef.current,
    state,
    preparing: active && !(state?.ready || state?.confirmed),
    confirmed: state?.confirmed === true,
  };
}
