// lib/wirex/cardSdk.ts
// The app side of Wirex's PCI card SDK (#2070): card number, expiry and CVV
// are drawn by Wirex inside its own rows (native views, or an iframe on web)
// and fetched from Wirex directly, so the values never reach our JavaScript or
// our servers. What the app still supplies are two credentials the SDK asks
// for: the Wirex user token and a one-time GetCardDetails action token.
//
// SECURITY: tokens are bearer credentials. They live only in this store, in
// memory, while a card sheet is open; nothing here logs or persists them.
import { isUserCancelledAuth } from "../support/isUserCancelledAuth";

/** The exact message Wirex's confirmation/signature/verify expects. */
export function cardDetailsConfirmationMessage(nonce: number): string {
  return `By signing this I confirm that I am executing action GetCardDetails at ${nonce}`;
}

export type CardSdkCredentials = {
  wallet: string;
  accessToken: string;
  /** Unix seconds; null when Wirex sent no expiry. */
  expiresAt: number | null;
  actionToken: string;
};

/** Wirex keeps an action token valid for 5 minutes; hand it out well inside that. */
export const CARD_SDK_ACTION_TOKEN_TTL_MS = 4 * 60 * 1000;
/** Refresh the user token this long before Wirex's own expiry. */
export const CARD_SDK_ACCESS_TOKEN_SKEW_SEC = 60;
/** How long a user token without an expiry is used for. */
export const CARD_SDK_ACCESS_TOKEN_FALLBACK_TTL_MS = 5 * 60 * 1000;

export type CardSdkCredentialStore = {
  getAccessToken: () => Promise<string>;
  getActionToken: () => Promise<string>;
  /** The wallet the held tokens belong to, if any. */
  wallet: () => string | null;
  /**
   * Start minting now, from the user's tap. On web the step-up is a passkey
   * ceremony, which the browser only allows from a user gesture; the sheet
   * that opens next picks the result up with takePrepared() instead of
   * starting a ceremony from an effect. Never rejects; the outcome waits for
   * takePrepared().
   */
  prepare: () => void;
  /**
   * The action token of the mint started by prepare(), handed out once.
   * Null when nothing was prepared (the caller must ask the user to tap).
   */
  takePrepared: () => Promise<string> | null;
  /** When the server last answered a mint with credentials (ms), or null. */
  credentialsAt: () => number | null;
  /** Drop every token, including a mint still in flight. */
  clear: () => void;
};

/**
 * Hands the SDK its credentials, minting both tokens together (one biometric
 * signature) and only when needed: an action token is given out once, and a
 * second request (the SDK reloading after its 2-minute hold) mints a fresh
 * pair. Concurrent requests share one mint.
 */
export function createCardSdkCredentialStore(
  mint: () => Promise<CardSdkCredentials>,
  now: () => number = () => Date.now(),
): CardSdkCredentialStore {
  type Held = { creds: CardSdkCredentials; mintedAt: number; actionUsed: boolean };
  let held: Held | null = null;
  let inFlight: Promise<Held> | null = null;
  let prepared: Promise<Held> | null = null;
  let mintedAt: number | null = null;
  let generation = 0;

  const fresh = (): Promise<Held> => {
    if (inFlight) return inFlight;
    const gen = generation;
    const run = mint()
      .then((creds) => {
        const next: Held = { creds, mintedAt: now(), actionUsed: false };
        // Cleared while signing: hand this caller its tokens, keep none.
        if (gen === generation) {
          held = next;
          mintedAt = next.mintedAt;
        }
        return next;
      })
      .finally(() => {
        if (inFlight === run) inFlight = null;
      });
    inFlight = run;
    return run;
  };

  const accessValid = (h: Held): boolean => {
    const t = now();
    if (h.creds.expiresAt === null) return t - h.mintedAt < CARD_SDK_ACCESS_TOKEN_FALLBACK_TTL_MS;
    return t < (h.creds.expiresAt - CARD_SDK_ACCESS_TOKEN_SKEW_SEC) * 1000;
  };

  const actionFresh = (h: Held): boolean =>
    !h.actionUsed && now() - h.mintedAt < CARD_SDK_ACTION_TOKEN_TTL_MS;

  return {
    async getAccessToken() {
      if (held && accessValid(held)) return held.creds.accessToken;
      return (await fresh()).creds.accessToken;
    },
    async getActionToken() {
      if (held && actionFresh(held)) {
        held.actionUsed = true;
        return held.creds.actionToken;
      }
      const next = await fresh();
      next.actionUsed = true;
      return next.creds.actionToken;
    },
    wallet: () => held?.creds.wallet ?? null,
    prepare() {
      if (held && actionFresh(held)) {
        prepared = Promise.resolve(held);
        return;
      }
      const run = fresh();
      prepared = run;
      run.catch((): undefined => undefined);
    },
    takePrepared() {
      const pending = prepared;
      prepared = null;
      if (!pending) return null;
      return pending.then((h) => {
        // Spent already (one-time token): the user has to tap for a fresh one.
        if (h.actionUsed) throw cardSdkNeedsTap();
        h.actionUsed = true;
        return h.creds.actionToken;
      });
    },
    credentialsAt: () => mintedAt,
    clear() {
      generation += 1;
      held = null;
      inFlight = null;
      prepared = null;
      mintedAt = null;
    },
  };
}

const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

/** An SDK error code as a support-safe token (never free text). */
export function safeCardSdkCode(code: unknown): string {
  return typeof code === "string" && SAFE_CODE.test(code) ? code : "unrecognized";
}

type RevealFieldLike = { field?: unknown; outcome?: unknown; error?: { code?: unknown } };
type RevealSnapshotLike = {
  state?: unknown;
  fields?: unknown;
  error?: { code?: unknown };
};

/** The native session holds revealed values this long; after it, rows stay masked until load(). */
export const CARD_SDK_SESSION_HOLD_MS = 120_000;

/**
 * Whether a native card row starts masked. Only the CVV is masked at first;
 * once the user tapped its eye to load the card again (the values had hidden
 * themselves), the remounted CVV row starts shown, or that tap would load the
 * card and still leave the CVV hidden.
 */
export function startsMasked(field: "pan" | "expiry" | "cvv", cvvAsked: boolean): boolean {
  return field === "cvv" && !cvvAsked;
}

function revealFields(snapshot: RevealSnapshotLike): RevealFieldLike[] {
  return Array.isArray(snapshot.fields)
    ? (snapshot.fields.filter((f) => f && typeof f === "object") as RevealFieldLike[])
    : [];
}

/**
 * Why a reveal failed, for the support dump: `card_sdk_reveal:<code>` plus
 * each failed field with its code. Codes and field names only; the SDK never
 * hands values to JavaScript, and free text is dropped.
 */
export function cardSdkRevealFailureReason(snapshot: RevealSnapshotLike): string {
  const failed = revealFields(snapshot)
    .filter((f) => f.outcome === "failed")
    .map((f) => `${safeCardSdkCode(f.field)}=${safeCardSdkCode(f.error?.code)}`);
  const head = `card_sdk_reveal:${safeCardSdkCode(snapshot.error?.code ?? snapshot.state)}`;
  return failed.length ? `${head}:${failed.join(",")}` : head;
}

export type CardSdkRevealOutcome =
  | { kind: "shown" }
  | { kind: "partial"; reason: string }
  | { kind: "failed"; reason: string }
  /** Nothing loaded and nothing failed: the user declined the signature. */
  | { kind: "none" };

/**
 * What one load() achieved, read from the per-field outcomes only. The
 * derived `loaded`/`failed` arrays are not trusted: the Android bridge sends
 * `{ state, fields, error? }` without them, and load() returns that raw object.
 */
export function cardSdkRevealOutcome(snapshot: RevealSnapshotLike): CardSdkRevealOutcome {
  const fields = revealFields(snapshot);
  const failed = fields.filter((f) => f.outcome === "failed").length;
  const loaded = fields.filter((f) => f.outcome === "loaded").length;
  if (snapshot.state === "error" || (failed > 0 && loaded === 0)) {
    return { kind: "failed", reason: cardSdkRevealFailureReason(snapshot) };
  }
  if (failed > 0) return { kind: "partial", reason: cardSdkRevealFailureReason(snapshot) };
  return loaded > 0 ? { kind: "shown" } : { kind: "none" };
}

/** A rejection the Wirex SDK reads as "the user declined" (`WirexDeclined`). */
export function cardSdkDeclined(): Error {
  return Object.assign(new Error("declined"), { code: "declined" });
}

/** Nothing was prepared from a tap: the reveal waits for the user to tap. */
export function cardSdkNeedsTap(): Error {
  return Object.assign(new Error("needs_tap"), { code: "needs_tap" });
}

export function isCardSdkNeedsTap(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "needs_tap";
}

/**
 * The user dismissed the step-up (Face ID / fingerprint on native, the
 * passkey sheet on web, where the browser answers NotAllowedError) or the SDK
 * reports that a decline ended the reveal. Not a failure and never reported.
 */
export function isCardRevealCancel(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.toLowerCase() === "declined") return true;
  return isUserCancelledAuth(error);
}

/** Why minting the SDK's credentials failed, as a support-safe code. */
export function cardSdkCredentialFailureCode(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const stepUp = text.match(/\bstep_up_[a-z_]+/);
  if (stepUp) return safeCardSdkCode(stepUp[0]);
  if (/lock(ed)?\s?out/i.test(text)) return "lockout";
  if (/not available|not enrolled/i.test(text)) return "biometrics_unavailable";
  if (/network request failed|failed to fetch|timed? ?out/i.test(text)) return "network";
  const code = (error as { code?: unknown } | null)?.code;
  return safeCardSdkCode(typeof code === "string" ? code : (error as Error | null)?.name);
}

/**
 * What the app's credential provider saw during one load(): the user
 * declined the step-up, or minting failed before Wirex was asked anything.
 */
export type CardSdkCredentialTrace = { declined: boolean; failure: string | null };

export function newCardSdkCredentialTrace(): CardSdkCredentialTrace {
  return { declined: false, failure: null };
}

/**
 * Serves one SDK credential request. A dismissed step-up becomes the SDK's
 * own decline (code `declined`), so the SDK abandons the reveal quietly
 * instead of reporting a missing credential; any other failure is recorded
 * for the support report and passed on unchanged.
 */
export async function serveCardSdkCredential(
  get: () => Promise<string>,
  trace: CardSdkCredentialTrace,
  declined: () => Error = cardSdkDeclined,
): Promise<string> {
  try {
    return await get();
  } catch (error: unknown) {
    if (isCardRevealCancel(error)) {
      trace.declined = true;
      throw declined();
    }
    trace.failure = cardSdkCredentialFailureCode(error);
    throw error;
  }
}

type RevealErrorLike = { code?: unknown; retryable?: unknown };

function isRetryableError(error: RevealErrorLike | undefined): boolean {
  if (!error) return false;
  return error.retryable === true || error.code === "temporary";
}

/**
 * A failed reveal Wirex says may work on a second try: the session error, or
 * every failed field, is `temporary` or flagged retryable.
 */
export function isRetryableCardSdkFailure(snapshot: RevealSnapshotLike): boolean {
  if (isRetryableError(snapshot.error as RevealErrorLike | undefined)) return true;
  const failed = revealFields(snapshot).filter((f) => f.outcome === "failed");
  return failed.length > 0 && failed.every((f) => isRetryableError(f.error as RevealErrorLike));
}

export type CardRevealLoadResult =
  | { kind: "shown" }
  | { kind: "partial"; reason: string }
  /** The user declined the step-up: close quietly, report nothing. */
  | { kind: "cancelled" }
  /** Wirex says try again: keep the sheet open with a retry button. */
  | { kind: "retry"; reason: string }
  /** Report to support. */
  | { kind: "failed"; reason: string };

function withCredentialsTime(reason: string, credentialsAt: number | null | undefined): string {
  const at = typeof credentialsAt === "number" ? new Date(credentialsAt).toISOString() : "none";
  return `${reason}:creds200=${at}`;
}

/**
 * What one native load() came to, from its snapshot (or its rejection) and
 * what the credential provider saw. A decline, or nothing loaded and nothing
 * failed, is the user saying no. A failure before any credential was served
 * is ours to report. A Wirex failure it marks temporary is offered again.
 * Reasons carry codes only, plus when the server last handed out credentials.
 */
export function classifyCardRevealLoad(input: {
  snapshot?: RevealSnapshotLike;
  loadError?: unknown;
  trace: CardSdkCredentialTrace;
  credentialsAt?: number | null;
}): CardRevealLoadResult {
  const { snapshot, loadError, trace, credentialsAt } = input;
  const stamp = (reason: string) => withCredentialsTime(reason, credentialsAt);
  if (snapshot && loadError === undefined) {
    const outcome = cardSdkRevealOutcome(snapshot);
    if (outcome.kind === "shown") return outcome;
    if (outcome.kind === "partial") return { kind: "partial", reason: stamp(outcome.reason) };
    if (trace.declined || outcome.kind === "none") return { kind: "cancelled" };
    if (trace.failure) {
      return { kind: "failed", reason: stamp(`card_sdk_reveal:credentials:${trace.failure}`) };
    }
    if (isRetryableCardSdkFailure(snapshot))
      return { kind: "retry", reason: stamp(outcome.reason) };
    return { kind: "failed", reason: stamp(outcome.reason) };
  }
  if (trace.declined || isCardRevealCancel(loadError)) return { kind: "cancelled" };
  if (trace.failure) {
    return { kind: "failed", reason: stamp(`card_sdk_reveal:credentials:${trace.failure}`) };
  }
  const raw = (loadError as { code?: unknown } | null)?.code;
  const code = safeCardSdkCode(typeof raw === "string" ? raw : (loadError as Error | null)?.name);
  if (code === "temporary") return { kind: "retry", reason: stamp(`card_sdk_reveal:load:${code}`) };
  return { kind: "failed", reason: stamp(`card_sdk_reveal:load:${code}`) };
}
