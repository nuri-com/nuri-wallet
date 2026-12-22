// What to do with a live Arkade balance read while an outgoing send is in
// flight. An Arkade send spends whole VTXOs and gets the change back as a new
// one, so between the two the wallet reports only the untouched VTXOs and the
// headline collapses by far more than was sent. The anchor holds the figure the
// user was promised — showing minus sent — until a read has actually caught up.
//
// Three reads can arrive while the anchor stands:
//   - BELOW the anchor      → either mid-send (the change is not back yet) or
//     settled lower than promised: the rail took a fee, or the change was dust.
//     For a send whose change comes back with it, a read within a fee of the
//     promise is the second. Further below, one read cannot tell them apart,
//     but that gap closes in seconds, so the same figure read again a while
//     later is settlement too. A collaborative exit's gap lasts until a round
//     settles its change, so its low reads are held.
//   - AT the pre-send total → a refresh that started before the send, or one
//     the server answered from the pre-send state. It looks like a settled
//     read only because nothing has moved yet; releasing on it publishes the
//     old balance and undoes the deduction, which is the snap-back this exists
//     to prevent.
//   - between the two       → the change has landed. Settled.
//
// Kept in its own import-free module so it is unit-testable without pulling the
// (native-dependency-heavy) balance store into the test environment.

export type OutgoingBalanceAnchor = {
  /** The total the balance should read once the send settles. */
  expected: number;
  /** What was showing when the send was armed. */
  preSendTotal: number;
  /** Past this the anchor gives up regardless — a send cannot hold forever. */
  expiresAt: number;
  /** The last read held below `expected`, waiting for a second to confirm it. */
  lowRead?: { total: number; atMs: number };
  /**
   * The change comes back with the send itself (an Arkade or Lightning send),
   * so a settled read below the promise is accepted. A collaborative exit's
   * change waits for a round, minutes away: its low reads are the in-between
   * state, so they are held until the change lands or the anchor expires.
   */
  settlesWithSend?: boolean;
};

// What a send may cost beyond its amount and still count as the promise kept:
// the larger of a flat floor (swap and network fees on a small send) and a
// share of the amount (percentage fees on a large one).
export const OUTGOING_FEE_TOLERANCE_MIN_SATS = 1_000;
export const OUTGOING_FEE_TOLERANCE_RATE = 0.01;
// How far apart two identical low reads must be to count as settled. The
// in-between state after a send lasts seconds; this outlasts it.
export const OUTGOING_LOW_READ_CONFIRM_MS = 10_000;

function feeToleranceSats(anchor: OutgoingBalanceAnchor): number {
  const sent = Math.max(0, anchor.preSendTotal - anchor.expected);
  return Math.max(OUTGOING_FEE_TOLERANCE_MIN_SATS, Math.ceil(sent * OUTGOING_FEE_TOLERANCE_RATE));
}

export type AnchorDecision =
  /** Publish the live read and drop the anchor. */
  | "accept"
  /** Keep showing the anchored figure; this read proves nothing. */
  | "hold";

/**
 * The ONE rule, so the store cannot hold a second opinion about the same read.
 *
 * A zero read is `hold` like any other undershoot; the store additionally
 * debounces zeros for a reason of its own, which is that a zero is worth
 * confirming even with no send in flight.
 */
export function decideAnchoredBalance(
  anchor: OutgoingBalanceAnchor,
  liveTotal: number,
  now: number,
): AnchorDecision {
  if (now > anchor.expiresAt) return "accept";
  if (liveTotal < anchor.expected) {
    // An exit's change is still a round away: every low read is the gap.
    if (!anchor.settlesWithSend) return "hold";
    // The send landed and the rail charged a fee on top: that IS the balance.
    // Holding it showed sats that were gone until the TTL ran out.
    if (anchor.expected - liveTotal <= feeToleranceSats(anchor)) return "accept";
    // The same figure again, well after the first: not the passing mid-send gap.
    const low = anchor.lowRead;
    if (low && low.total === liveTotal && now - low.atMs >= OUTGOING_LOW_READ_CONFIRM_MS) {
      return "accept";
    }
    // Mid-send: the spent VTXO is gone and its change has not returned.
    // Publishing it would empty the balance in front of the user, and a later
    // stale pre-send read would then put the spent sats back on screen.
    return "hold";
  }
  // ABOVE the pre-send total, the wallet holds more than it did when the send
  // was armed — only an incoming payment explains that, and it is authoritative
  // about money the anchor never knew about. Suppressing it hid received sats
  // for the whole hold; deducting the send from it again hid them just as long
  // when the read already had the send applied. The read is published as it
  // stands and the anchor is done: the send it described is no longer the whole
  // truth about this wallet.
  if (liveTotal > anchor.preSendTotal) return "accept";
  // AT the pre-send total exactly: a refresh answered from the pre-send state.
  // Releasing on it undoes the deduction and snaps the balance back.
  if (liveTotal === anchor.preSendTotal) return "hold";
  return "accept";
}

/**
 * The anchor after a read it held, so the next read can confirm a low one. A
 * different low figure starts the wait again; any other read clears it, so
 * only CONSECUTIVE matching reads count.
 */
export function noteHeldRead(
  anchor: OutgoingBalanceAnchor,
  liveTotal: number,
  now: number,
): OutgoingBalanceAnchor {
  if (liveTotal >= anchor.expected) {
    if (!anchor.lowRead) return anchor;
    const { lowRead: _cleared, ...rest } = anchor;
    return rest;
  }
  if (anchor.lowRead?.total === liveTotal) return anchor;
  return { ...anchor, lowRead: { total: liveTotal, atMs: now } };
}
