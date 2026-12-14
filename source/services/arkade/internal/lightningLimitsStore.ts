// The Lightning send and receive limits the app shows while an amount is typed
// (dependency-free store; the hook and server read are in ../lightningLimits).
//
// They are the solver's live card, which the Arkade server reads from the
// solver's relay (/arkade/lightning/limits), so a limit Arkade raises reaches
// the keypad without an app update. There is no fallback: until the server has
// answered, `loaded` is false and nothing is known, and a side the server
// reports as null (no live solver card) is unavailable, not a default range.
// The solver still refuses an amount it will not fill; these only say so
// earlier.

export type SatsRange = { minSats: number; maxSats: number };
export type ArkadeLightningLimits = {
  /** The server has answered at least once. */
  loaded: boolean;
  /** Null: Lightning send is unavailable right now. */
  send: SatsRange | null;
  /** Null: Lightning receive is unavailable right now. */
  receive: SatsRange | null;
};

export const UNKNOWN_LIGHTNING_LIMITS: ArkadeLightningLimits = {
  loaded: false,
  send: null,
  receive: null,
};

/** Read the server again at most this often. */
const REFRESH_EVERY_MS = 5 * 60 * 1000;

let limits = UNKNOWN_LIGHTNING_LIMITS;
let lastReadMs = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function range(raw: unknown): SatsRange | null {
  const r = raw as { min_sats?: unknown; max_sats?: unknown } | null | undefined;
  const minSats = Math.trunc(Number(r?.min_sats));
  const maxSats = Math.trunc(Number(r?.max_sats));
  if (!Number.isSafeInteger(minSats) || !Number.isSafeInteger(maxSats)) return null;
  if (minSats <= 0 || maxSats < minSats) return null;
  return { minSats, maxSats };
}

/**
 * The server's answer, or null when it is not one (not an object with
 * `ok: true`), so the read does not count. A side that is missing, null or
 * invalid in an answer is unavailable: the last range is never kept for it.
 * Receive switched off on the server is unavailable too.
 */
export function parseLightningLimits(raw: unknown): ArkadeLightningLimits | null {
  const r = raw as
    | { ok?: unknown; send?: unknown; receive?: unknown; receive_enabled?: unknown }
    | null
    | undefined;
  if (!r || typeof r !== "object" || r.ok !== true) return null;
  return {
    loaded: true,
    send: range(r.send),
    receive: r.receive_enabled === false ? null : range(r.receive),
  };
}

export function getArkadeLightningLimits(): ArkadeLightningLimits {
  return limits;
}

const sameRange = (a: SatsRange | null, b: SatsRange | null): boolean =>
  a === b || (!!a && !!b && a.minSats === b.minSats && a.maxSats === b.maxSats);

function setLimits(next: ArkadeLightningLimits): void {
  const same =
    next.loaded === limits.loaded &&
    sameRange(next.send, limits.send) &&
    sameRange(next.receive, limits.receive);
  if (same) return;
  limits = next;
  for (const listener of listeners) listener();
}

/** Re-read the limits unless they were read in the last few minutes. */
export function refreshArkadeLightningLimits(
  read: () => Promise<unknown>,
  nowMs: number = Date.now(),
): Promise<void> {
  if (inFlight) return inFlight;
  if (lastReadMs && nowMs - lastReadMs < REFRESH_EVERY_MS) return Promise.resolve();
  inFlight = (async () => {
    try {
      const next = parseLightningLimits(await read());
      if (next) {
        setLimits(next);
        lastReadMs = nowMs;
      }
    } catch {
      // Unreachable or refused: nothing new is learned and the next read tries
      // again. The server mints and routes, and refuses on its own once its
      // card is gone.
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export function subscribeArkadeLightningLimits(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only. */
export function resetArkadeLightningLimitsForTest(): void {
  limits = UNKNOWN_LIGHTNING_LIMITS;
  lastReadMs = 0;
  inFlight = null;
  listeners.clear();
}
