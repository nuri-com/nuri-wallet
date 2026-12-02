// Whether the home writes balances in bitcoin instead of the display currency
// (Lennard, 24 Nov 2026: "add bitcoin to display currency option in settings").
// Bitcoin is offered in the display currency list, but it is kept as its own
// flag over the fiat display currency: prices, conversions, send screens and
// the history still need a fiat currency, and they keep the last one picked.
// A DEVICE preference like the display currency: stored here, kept across
// logout.
//
// Plain logic with its storage injected, so it is testable without React
// Native. `balanceUnit.ts` wires the real storage.

export const BALANCE_UNIT_STORAGE_KEY = "@nuri:balance_unit:v1";

export type BalanceUnitStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

type Listener = (inBitcoin: boolean) => void;

export class BalanceUnitStore {
  private inBitcoin = false;
  private readonly listeners = new Set<Listener>();
  // A choice made while the stored one is still loading wins over the load.
  private revision = 0;

  constructor(private readonly storage: BalanceUnitStorage) {}

  /** Loads the stored choice. Anything unreadable is the display currency. */
  async initialize(): Promise<void> {
    const revision = this.revision;
    let stored: string | null = null;
    try {
      stored = await this.storage.getItem(BALANCE_UNIT_STORAGE_KEY);
    } catch {}
    if (revision !== this.revision) return;
    this.apply(stored === "btc");
  }

  isBitcoin(): boolean {
    return this.inBitcoin;
  }

  /** Applies at once; the write is best effort (the in-memory choice stands). */
  async setBitcoin(inBitcoin: boolean): Promise<void> {
    this.revision += 1;
    this.apply(inBitcoin);
    try {
      await this.storage.setItem(BALANCE_UNIT_STORAGE_KEY, inBitcoin ? "btc" : "fiat");
    } catch {}
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private apply(inBitcoin: boolean): void {
    if (inBitcoin === this.inBitcoin) return;
    this.inBitcoin = inBitcoin;
    for (const listener of this.listeners) listener(inBitcoin);
  }
}
