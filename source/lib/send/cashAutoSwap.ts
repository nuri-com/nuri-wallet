// lib/send/cashAutoSwap.ts
// One cash currency: money that arrives in the other stable (sent in it,
// withdrawn from the card, or held from before a switch) is offered as a
// reviewed swap into the cash currency; nothing swaps without the user. The
// offer takes the balance cut down to whole cents; there is no minimum of our
// own, but the swap providers have theirs. Never while a review is open, never
// twice for the same reading.

function wholeCents(held: number | null | undefined): number {
  if (typeof held !== "number" || !Number.isFinite(held) || held <= 0) return 0;
  // Rounded to 4 places first so a float such as 12.3 * 100 = 1229.9999 keeps its cent.
  return Math.floor(Math.round(held * 1e6) / 1e4);
}

/** The amount to swap: whole cents, at least one; null when there is nothing. */
export function cashSwapAmount(held: number | null | undefined): number | null {
  const cents = wholeCents(held);
  return cents >= 1 ? cents / 100 : null;
}

export type CashSwapStep = "wait" | "reset" | "start" | "idle";

/**
 * What the other stable's latest reading calls for. Nothing while a review is
 * open or money is already leaving it; a zero reading means the money left, so the
 * same amount arriving later is new money; a reading already tried is never
 * tried again (the caller asks anew when the balance changes).
 */
export function cashSwapStep(s: {
  running: boolean;
  leaving: boolean;
  reading: number | null | undefined;
  key: string;
  taken: string | null;
}): CashSwapStep {
  if (s.running || s.leaving) return "wait";
  if (s.reading === 0) return "reset";
  if (cashSwapAmount(s.reading) === null || s.taken === s.key) return "idle";
  return "start";
}
