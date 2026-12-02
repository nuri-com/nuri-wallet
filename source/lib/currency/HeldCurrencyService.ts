// lib/currency/HeldCurrencyService.ts
// The cash currency: the one stable the wallet holds (Euro = Base EURC, Dollar
// = Base USDC), the one it pays from, and the one the card settles in. Apart
// from the display currency, which only changes how figures are written and
// never decides this (Lennard, 26 Nov 2026: the display currency is purely
// display).
//
// It is the wallet's, not the device's: every device of the wallet must hold
// the same stable, or each would swap the other's money back. So the choice is
// kept on the device AND mirrored, encrypted, to the wallet's Nostr relays with
// when it was made; the newest choice wins on every device.
//
// A wallet nobody chose for (every wallet that predates the setting) takes the
// stable it already holds most of, once, and keeps it: a default is never
// re-derived later. Nothing is swapped on a default; only a choice the user
// made (Settings > Cash currency, here or on another device) and a relay read
// that actually completed let the home move money between the two stables
// (sentinel review of #1875, 26 Nov 2026).

import AsyncStorage from "@react-native-async-storage/async-storage";

import { EventBus } from "../../services/events/AppEventBusService";
import {
  publishCashCurrencyToNostr,
  restoreCashCurrencyFromNostr,
} from "../../services/nostr/NostrBackupService";
import { type DisplayCurrency, parseDisplayCurrency } from "./homeCurrencyStore";

export const HELD_CURRENCY_STORAGE_KEY = "@nuri:held_currency:v1";

/** `changedAtMs` 0 is a default nobody chose; a choice carries when it was made. */
type Stored = { currency: DisplayCurrency; changedAtMs: number };
type Listener = (currency: DisplayCurrency) => void;

const UNSET: Stored = { currency: "EUR", changedAtMs: 0 };

export function parseStoredHeldCurrency(raw: string | null): Stored | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { currency?: unknown; changedAtMs?: unknown };
    const currency = parseDisplayCurrency(value.currency);
    const changedAtMs = Number(value.changedAtMs);
    return currency && Number.isFinite(changedAtMs) ? { currency, changedAtMs } : null;
  } catch {
    return null;
  }
}

/** The choice that wins between this device's and the relays': the newer one. */
export function newerHeldChoice(local: Stored, remote: Stored | null): Stored {
  return remote && remote.changedAtMs > local.changedAtMs ? remote : local;
}

/**
 * The default for a wallet nobody chose for: the stable it holds more of, by
 * value in one currency; Euro when it holds neither. Null while a balance or
 * the rate between the two is unknown, so a default is never taken on a guess.
 */
export function defaultHeldCurrency(values: {
  euro: number | null;
  dollar: number | null;
}): DisplayCurrency | null {
  const { euro, dollar } = values;
  if (euro === null || dollar === null) return null;
  return dollar > euro ? "USD" : "EUR";
}

class HeldCurrencyService {
  private current: Stored = UNSET;
  /** Something is stored on this device: a choice, or a default already taken. */
  private stored = false;
  private readonly listeners = new Set<Listener>();
  private synced = false;

  async initialize(): Promise<void> {
    const stored = parseStoredHeldCurrency(
      await AsyncStorage.getItem(HELD_CURRENCY_STORAGE_KEY).catch((): null => null),
    );
    this.stored = stored !== null;
    this.apply(stored ?? UNSET);
  }

  getHeldCurrency(): DisplayCurrency {
    return this.current.currency;
  }

  /** The user chose it (here or on another device), not a default. */
  isChosen(): boolean {
    return this.current.changedAtMs > 0;
  }

  /** No choice and no default stored yet: the home takes one from the balances. */
  needsDefault(): boolean {
    return !this.stored;
  }

  /**
   * Takes the default once and keeps it on this device only: it is not a
   * choice, so it is never mirrored, and any real choice (newer by
   * definition) still wins over it.
   */
  async adoptDefault(currency: DisplayCurrency): Promise<void> {
    if (this.stored) return;
    const next = { currency, changedAtMs: 0 };
    this.stored = true;
    this.apply(next);
    await AsyncStorage.setItem(HELD_CURRENCY_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
  }

  /** The relays answered at least once this session. */
  isSynced(): boolean {
    return this.synced;
  }

  /**
   * Takes a newer choice another device made. Never throws. Only a read that
   * completed counts: after a timeout or an unreadable answer the session
   * stays unsynced, so nothing swaps on a choice that may be stale.
   */
  async syncFromRelays(): Promise<boolean> {
    try {
      const { choice, answered } = await restoreCashCurrencyFromNostr();
      if (!answered) return false;
      const next = newerHeldChoice(this.current, choice);
      if (next !== this.current) {
        this.stored = true;
        this.apply(next);
        await AsyncStorage.setItem(HELD_CURRENCY_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      }
      this.synced = true;
      EventBus.emit("heldCurrency:synced", { currency: this.current.currency });
      return true;
    } catch {
      return false;
    }
  }

  /** The user switched (after the swap into it went out): saved here and on the relays. */
  async setHeldCurrency(currency: DisplayCurrency): Promise<void> {
    const next = { currency, changedAtMs: Date.now() };
    this.stored = true;
    this.apply(next);
    await AsyncStorage.setItem(HELD_CURRENCY_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
    await publishCashCurrencyToNostr(next).catch((error: unknown) => {
      console.warn(
        "[HeldCurrency] relay publish failed:",
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  /**
   * Logout: the choice is the wallet's, so the next wallet on this device
   * starts with nothing chosen and its own relays, never from this one.
   */
  async reset(): Promise<void> {
    await AsyncStorage.removeItem(HELD_CURRENCY_STORAGE_KEY).catch(() => {});
    this.synced = false;
    this.stored = false;
    this.apply(UNSET);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private apply(next: Stored): void {
    const changed =
      next.currency !== this.current.currency ||
      next.changedAtMs > 0 !== this.current.changedAtMs > 0;
    this.current = next;
    if (changed) for (const listener of this.listeners) listener(next.currency);
  }
}

export const heldCurrencyService = new HeldCurrencyService();
