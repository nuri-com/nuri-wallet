// The review screen's confirmation, shared with the code that signs.
//
// A review prepares its payment while the user reads it: the order, the
// transaction and the passkey challenge all exist before the button is
// tapped, so the tap itself is the signature. Whatever is being prepared stops
// at two places and waits here for that tap: right before a passkey ceremony,
// and right before anything is sent (a payment that needs no passkey prompt
// must not leave either).
//
// iPhone runs the passkey inside a WebView that needs its own in-page tap, so
// there the pending ceremony is handed to the review, which lays the WebView
// over its button: that tap is the confirmation.
import { Platform } from "react-native";
import type { WebAuthnPrfRequestPayload } from "./WebAuthnPrfService";

export type ReviewConsentState = {
  /** The payment is prepared and waits for the tap. */
  ready: boolean;
  /** iPhone: the passkey ceremony to lay over the button. */
  inlineRequest: WebAuthnPrfRequestPayload | null;
  /** The user confirmed. */
  confirmed: boolean;
  /** The user backed out, or the prepared payment went stale. */
  ended: boolean;
};

export type ReviewConsent = {
  state: () => ReviewConsentState;
  subscribe: (listener: () => void) => () => void;
  /** Resolves at the tap. Rejects when the user backs out or it goes stale.
   *  Calling it says "prepared up to here": the button may be tapped. */
  given: () => Promise<void>;
  /** The same wait for a bystander (the screen itself): it does not make the
   *  button tappable. */
  whenConfirmed: () => Promise<void>;
  /** The button was tapped. False when the tap was refused (the prepared
   *  payment is no longer valid): nothing is confirmed and nothing continues. */
  confirm: () => boolean;
  /** The in-page passkey tap answered (iPhone): confirmed, ceremony done.
   *  False when the tap was refused: the ceremony must not be answered. */
  confirmedInline: () => boolean;
  /** The user backed out. */
  cancel: () => void;
  /** The prepared payment is no longer usable (its ceremony timed out). */
  expire: () => void;
};

/**
 * How the review is armed.
 *
 * `canConfirm` is the screen's own veto: the tap is refused when the prepared
 * payment is no longer valid - its quote expired while the review was read,
 * so the amount it decided may not be sent. The refusal confirms nothing: the
 * screen refreshes the quote and asks again.
 */
export type ReviewConsentOptions = {
  canConfirm?: () => boolean;
};

/** A prepared payment waits this long for the tap before it is redone. */
export const REVIEW_CONSENT_WAIT_MS = 75_000;

class ReviewConsentEnded extends Error {
  constructor(reason: "cancelled" | "expired") {
    super(
      reason === "cancelled"
        ? "NotAllowedError: the review was closed before it was confirmed"
        : "review_consent_expired: the prepared payment was not confirmed in time",
    );
    this.name = reason === "cancelled" ? "NotAllowedError" : "ReviewConsentExpired";
  }
}

/** A refused stale confirmation is the same expected stop as a timed-out review. */
export function reviewConsentExpiredError(): Error {
  return new ReviewConsentEnded("expired");
}

let armed: ReviewConsent | null = null;

export function isReviewConsentExpired(error: unknown): boolean {
  return error instanceof Error && error.name === "ReviewConsentExpired";
}

/** The review opened: what it prepares from here waits for its tap. */
export function armReviewConsent(options: ReviewConsentOptions = {}): ReviewConsent {
  const listeners = new Set<() => void>();
  let current: ReviewConsentState = {
    ready: false,
    inlineRequest: null,
    confirmed: false,
    ended: false,
  };
  let endedWith: "cancelled" | "expired" | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const waiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const set = (patch: Partial<ReviewConsentState>) => {
    current = { ...current, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const stopTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const end = (reason: "cancelled" | "expired") => {
    if (current.confirmed || current.ended) return;
    endedWith = reason;
    stopTimer();
    set({ ended: true, ready: false, inlineRequest: null });
    for (const waiter of waiters.splice(0)) waiter.reject(new ReviewConsentEnded(reason));
    if (armed === consent) armed = null;
  };
  const confirmNow = (): boolean => {
    if (current.confirmed) return true;
    if (current.ended) return false;
    // The prepared payment may have gone stale while the review was read (its
    // quote expired). Then the tap confirms nothing: the prepared payment
    // does not continue, and the screen prices the amount again.
    if (options.canConfirm && !options.canConfirm()) return false;
    stopTimer();
    set({ confirmed: true, ready: false, inlineRequest: null });
    for (const waiter of waiters.splice(0)) waiter.resolve();
    // One tap, one payment: whatever asks later prompts the usual way.
    if (armed === consent) armed = null;
    return true;
  };
  const consent: ReviewConsent = {
    state: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    given: () => {
      if (current.confirmed) return Promise.resolve();
      if (current.ended) return Promise.reject(new ReviewConsentEnded(endedWith ?? "cancelled"));
      return new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
        if (!current.ready) {
          set({ ready: true });
          timer = setTimeout(() => end("expired"), REVIEW_CONSENT_WAIT_MS);
        }
      });
    },
    whenConfirmed: () => {
      if (current.confirmed) return Promise.resolve();
      if (current.ended) return Promise.reject(new ReviewConsentEnded(endedWith ?? "cancelled"));
      return new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    confirm: confirmNow,
    confirmedInline: confirmNow,
    cancel: () => end("cancelled"),
    expire: () => end("expired"),
  };
  // A review left armed (its screen went away without telling) is replaced.
  armed?.cancel();
  armed = consent;
  // Internal: the overlay hands an iPhone ceremony over through this.
  inlineOffers.set(consent, (request) => {
    if (current.confirmed || current.ended) return false;
    set({ inlineRequest: request, ready: true });
    return true;
  });
  return consent;
}

const inlineOffers = new WeakMap<ReviewConsent, (r: WebAuthnPrfRequestPayload | null) => boolean>();

/**
 * Before a passkey ceremony. With a review armed, Android and the web wait for
 * its tap and then prompt at once. iPhone does not wait here: its ceremony is
 * the WebView the review shows over its button.
 */
export async function awaitReviewTapBeforePasskey(): Promise<void> {
  const consent = armed;
  if (!consent || Platform.OS === "ios") return;
  await consent.given();
}

/**
 * Before a signed payment is sent. A review that prepared it holds it here
 * until its tap, also when no passkey prompt was needed to sign (a cached
 * approval): nothing a review prepares leaves without that tap.
 */
export async function awaitReviewConsentBeforeSend(): Promise<void> {
  await armed?.given();
}

/** iPhone: an armed review takes the ceremony instead of the full screen. */
export function offerPasskeyRequestToReview(request: WebAuthnPrfRequestPayload): boolean {
  const consent = armed;
  if (!consent) return false;
  return inlineOffers.get(consent)?.(request) ?? false;
}

/** iPhone: the ceremony the review was showing is over (answered or timed out). */
export function reviewHoldingPasskeyRequest(id: string): ReviewConsent | null {
  const consent = armed;
  return consent && consent.state().inlineRequest?.id === id ? consent : null;
}
