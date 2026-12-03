/**
 * Whether an amount screen's keypad should use its compact size
 * (components/AmountKeypad), decided from what the screen measured.
 *
 * A short phone in a browser tab (Safari's bottom bar on screen) leaves too
 * little height for the amount, the full-size keypad and the confirm button, so
 * the screen had to scroll and the last key row slid under the footer. The
 * keypad gives up height first: once the content is taller than its scroll
 * viewport it switches to the compact keys, and only a screen too short even
 * for those still scrolls.
 *
 * The content box grows to fill the viewport, so its height only says "too
 * tall", never how much room is spare. The spare room is read where it ends up
 * instead: the empty height around the amount (SendAmountHero centres its
 * content in a growing box). Compact goes back to the full keys when that room
 * holds the difference between the two keypad heights, so a moment of overflow
 * (a balance loading, a line that came and went) no longer keeps short keys for
 * the whole visit (Lennard, 24 Nov 2026: short keys over an empty gap). A
 * re-try that overflows again is not repeated at the same viewport height, so
 * the keys never flip back and forth. A growing viewport also re-tries.
 */
export type KeypadFit = {
  compact: boolean;
  viewportHeight: number;
  contentHeight: number;
  /** The keypad's height at full size and compact, once each was drawn. */
  keypadFull: number;
  keypadCompact: number;
  /** The empty height around the amount. */
  spare: number;
  /** A viewport height at which the full keys did not fit after a re-try. */
  failedAt: number;
  /** The full keys are back on a re-try, not yet measured. */
  retried?: boolean;
};

export const INITIAL_KEYPAD_FIT: KeypadFit = {
  compact: false,
  viewportHeight: 0,
  contentHeight: 0,
  keypadFull: 0,
  keypadCompact: 0,
  spare: 0,
  failedAt: 0,
};

/** Layout rounding: a sub-pixel difference is not an overflow. */
const TOLERANCE_PX = 1;
/** The content's bottom padding also grows with the full keys (sm to lg). */
const PADDING_SLACK_PX = 16;

export function nextKeypadFit(
  state: KeypadFit,
  measured: {
    viewportHeight?: number;
    contentHeight?: number;
    keypadHeight?: number;
    spare?: number;
  },
): KeypadFit {
  const viewportHeight = measured.viewportHeight ?? state.viewportHeight;
  const contentHeight = measured.contentHeight ?? state.contentHeight;
  const spare = measured.spare ?? state.spare;
  let { keypadFull, keypadCompact, failedAt } = state;
  if (measured.keypadHeight != null && measured.keypadHeight > 0) {
    if (state.compact) keypadCompact = measured.keypadHeight;
    else keypadFull = measured.keypadHeight;
  }
  let compact = state.compact;
  if (compact && viewportHeight > state.viewportHeight + TOLERANCE_PX) {
    compact = false;
    failedAt = 0;
  }
  if (!compact && viewportHeight > 0 && contentHeight > viewportHeight + TOLERANCE_PX) {
    // Full keys that overflow right after a re-try: remember where.
    if (state.retried) failedAt = viewportHeight;
    compact = true;
  }
  let retried = false;
  if (
    compact &&
    state.compact &&
    keypadFull > 0 &&
    keypadCompact > 0 &&
    Math.abs(viewportHeight - failedAt) > TOLERANCE_PX &&
    spare >= keypadFull - keypadCompact + PADDING_SLACK_PX
  ) {
    compact = false;
    retried = true;
  }
  if (
    compact === state.compact &&
    viewportHeight === state.viewportHeight &&
    contentHeight === state.contentHeight &&
    keypadFull === state.keypadFull &&
    keypadCompact === state.keypadCompact &&
    spare === state.spare &&
    failedAt === state.failedAt &&
    retried === Boolean(state.retried)
  ) {
    return state;
  }
  return {
    compact,
    viewportHeight,
    contentHeight,
    keypadFull,
    keypadCompact,
    spare,
    failedAt,
    ...(retried ? { retried } : {}),
  };
}
