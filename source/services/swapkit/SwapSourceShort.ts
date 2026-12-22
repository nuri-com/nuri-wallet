// The source holds less onchain than the move asked for. A quote is never
// silently made for less: the caller states what is there and the user picks
// that amount deliberately (#2194).
export class SourceBalanceShortError extends Error {
  /** What the source really holds onchain, in its own unit. */
  readonly available: number;
  constructor(available: number) {
    super(`Only ${available} available onchain.`);
    this.name = "SourceBalanceShortError";
    this.available = available;
  }
}

/** The real onchain amount a short quote reported, or null for any other error. */
export function shortSourceBalance(error: unknown): number | null {
  return error instanceof SourceBalanceShortError ? error.available : null;
}
