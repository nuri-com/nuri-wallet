// lib/wirex/cardSdk.ts
// The app side of Wirex's PCI card SDK (#2070): card number, expiry and CVV
// are drawn by Wirex inside its own rows (native views, or an iframe on web)
// and fetched from Wirex directly, so the values never reach our JavaScript or
// our servers. What the app still supplies are two credentials the SDK asks
// for: the Wirex user token and a one-time GetCardDetails action token.
//
// SECURITY: tokens are bearer credentials. They live only in this store, in
// memory, while a card sheet is open; nothing here logs or persists them.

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
  let generation = 0;

  const fresh = (): Promise<Held> => {
    if (inFlight) return inFlight;
    const gen = generation;
    const run = mint()
      .then((creds) => {
        const next: Held = { creds, mintedAt: now(), actionUsed: false };
        // Cleared while signing: hand this caller its tokens, keep none.
        if (gen === generation) held = next;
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

  return {
    async getAccessToken() {
      if (held && accessValid(held)) return held.creds.accessToken;
      return (await fresh()).creds.accessToken;
    },
    async getActionToken() {
      if (held && !held.actionUsed && now() - held.mintedAt < CARD_SDK_ACTION_TOKEN_TTL_MS) {
        held.actionUsed = true;
        return held.creds.actionToken;
      }
      const next = await fresh();
      next.actionUsed = true;
      return next.creds.actionToken;
    },
    wallet: () => held?.creds.wallet ?? null,
    clear() {
      generation += 1;
      held = null;
      inFlight = null;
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
