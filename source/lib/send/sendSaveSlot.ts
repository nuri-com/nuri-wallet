// lib/send/sendSaveSlot.ts
// The contacts sends will save, each bound to the send attempt that will
// save it. A named recipient chosen on the recipient step is armed and gets an
// opaque token; the amount screen carries the token it was opened with and
// hands it back with its own success report. Only that token's entry is
// written, once, so:
//   - a screen closing before it reports success still saves (the token
//     travels with the report, not with screen state);
//   - an unrelated payment (an eSIM invoice, a scan) carries no token and
//     saves nothing, even after a named send was cancelled;
//   - a late success of an older attempt saves that attempt's recipient and
//     never a newer one's.
// Pure: the book and the write are the caller's.

export type SendSaveSlot<R, B> = {
  /** A named recipient was chosen: their send saves them into `book`. Returns the attempt's token. */
  arm(recipient: R, book: B): number;
  /** That attempt will never report success (it could not open). */
  cancel(token: number): void;
  /** Reset or sign-out: no armed attempt may save any more. */
  clear(): void;
  /** An attempt reported success: what to save, once, or null. */
  take(token: number | null | undefined): { recipient: R; book: B } | null;
};

/** The attempt an amount screen was opened with; it reports the token back with its success. */
export type SaveContactOffer = { token: number };

/** Attempts kept at once; older abandoned ones are dropped first. */
export const SEND_SAVE_SLOT_MAX = 20;

export function createSendSaveSlot<R, B>(): SendSaveSlot<R, B> {
  const entries = new Map<number, { recipient: R; book: B }>();
  let next = 0;
  return {
    arm(recipient, book) {
      next += 1;
      entries.set(next, { recipient, book });
      while (entries.size > SEND_SAVE_SLOT_MAX) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return next;
    },
    cancel(token) {
      entries.delete(token);
    },
    clear() {
      entries.clear();
    },
    take(token) {
      if (token == null) return null;
      const entry = entries.get(token);
      if (!entry) return null;
      entries.delete(token);
      return entry;
    },
  };
}
