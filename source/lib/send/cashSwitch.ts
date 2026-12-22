// lib/send/cashSwitch.ts
// One cash currency (#2194). Money in the other currency, in the wallet and on
// the card, becomes the cash currency on ONE screen: the card's part is
// withdrawn first, the screen waits until it is really onchain, then one swap
// of the real total is priced for the user to accept. Nothing is offered or
// swapped without the user opening it.
import { isUserCancelledAuth } from "../support/isUserCancelledAuth";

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

/** How long the screen waits for card money to show up onchain. */
export const CARD_ARRIVAL_TIMEOUT_MS = 180_000;
const CARD_ARRIVAL_POLL_MS = 4_000;

/**
 * Polls the real onchain balance until it holds at least `atLeast`. Returns
 * that reading, or null once `timeoutMs` passed. A failed read is retried.
 */
export async function waitForOnchainArrival(input: {
  read: () => Promise<number>;
  atLeast: number;
  timeoutMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<number | null> {
  const timeoutMs = input.timeoutMs ?? CARD_ARRIVAL_TIMEOUT_MS;
  const intervalMs = input.intervalMs ?? CARD_ARRIVAL_POLL_MS;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.now ?? Date.now;
  const deadline = now() + timeoutMs;
  // One base unit of slack: the withdrawal is cut to the token's 6 decimals.
  const target = input.atLeast - 1e-6;
  for (;;) {
    const balance = await input.read().catch((): null => null);
    if (balance !== null && Number.isFinite(balance) && balance >= target) return balance;
    if (now() >= deadline) return null;
    await sleep(intervalMs);
  }
}

export type CardMoneyIn =
  /** The card money is onchain: the source's real balance. */
  | { kind: "arrived"; amount: number }
  /** Withdrawn (or maybe withdrawn) but not onchain yet: wait again, never withdraw again. */
  | { kind: "late" }
  /** The balance before the withdrawal could not be read: nothing moved, try again. */
  | { kind: "unread" }
  /** The user dismissed an approval: nothing moved. */
  | { kind: "cancelled" }
  /** The withdrawal failed and nothing moved (already reported to support). */
  | { kind: "failed" };

/** Thrown before a withdrawal whose starting balance could not be read: nothing moved. */
export class CashBaselineUnreadError extends Error {
  constructor() {
    super("cash_baseline_unread");
    this.name = "CashBaselineUnreadError";
  }
}

const BASELINE_ATTEMPTS = 3;
const BASELINE_RETRY_MS = 1_500;

/**
 * The real onchain balance before the card money is withdrawn. Arrival is that
 * figure plus the card's part, so it must be known: an unknown one taken as
 * zero let money already in the wallet pass for the card money, and priced the
 * switch without it. Retried a couple of times, then refused before anything moves.
 */
export async function readCashBaseline(
  read: () => Promise<number>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const balance = await read().catch((): null => null);
    if (balance !== null && Number.isFinite(balance) && balance >= 0) return balance;
    if (attempt >= BASELINE_ATTEMPTS) throw new CashBaselineUnreadError();
    await sleep(BASELINE_RETRY_MS);
  }
}

/**
 * The two steps a switch with card money runs: read the balance before, then
 * withdraw; then wait until that balance plus the card's part is onchain. The
 * caller's own logic, kept here so it is tested as it runs.
 */
export function cardFirstSteps(input: {
  read: () => Promise<number>;
  amount: number;
  withdraw: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  waitFor?: typeof waitForOnchainArrival;
}): { withdraw: () => Promise<void>; arrived: () => Promise<number | null> } {
  // Unknown until the balance before was read: nothing can count as arrived.
  let atLeast = Number.POSITIVE_INFINITY;
  const waitFor = input.waitFor ?? waitForOnchainArrival;
  return {
    withdraw: async () => {
      // Unreadable: refused here, before anything moves (never taken as zero).
      const before = await readCashBaseline(input.read, input.sleep);
      atLeast = before + input.amount;
      await input.withdraw();
    },
    arrived: () => waitFor({ read: input.read, atLeast }),
  };
}

/**
 * The card part of a switch. `withdrawn` says the withdrawal already ran on
 * this screen, so a retry only waits. An unconfirmed withdrawal may have moved
 * the money, so it is waited for like a finished one and never run twice.
 */
export async function bringCardMoneyIn(steps: {
  withdrawn: boolean;
  withdraw: () => Promise<void>;
  arrived: () => Promise<number | null>;
}): Promise<CardMoneyIn> {
  if (!steps.withdrawn) {
    try {
      await steps.withdraw();
    } catch (error) {
      if (error instanceof CashBaselineUnreadError) return { kind: "unread" };
      const unresolved = Boolean((error as { unresolved?: boolean } | null)?.unresolved);
      if (!unresolved)
        return isUserCancelledAuth(error) ? { kind: "cancelled" } : { kind: "failed" };
    }
  }
  const amount = await steps.arrived();
  return amount === null ? { kind: "late" } : { kind: "arrived", amount };
}
