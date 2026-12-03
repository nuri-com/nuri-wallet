import { useSyncExternalStore } from "react";

import { heldCurrencyService } from "./HeldCurrencyService";
import type { DisplayCurrency } from "./homeCurrencyStore";

const subscribe = (onChange: () => void) => heldCurrencyService.subscribe(onChange);
const getSnapshot = () => heldCurrencyService.getHeldCurrency();

/** The cash currency the wallet holds and pays from (not the display currency). */
export function useHeldCurrency(): DisplayCurrency {
  return useSyncExternalStore(subscribe, getSnapshot);
}

const getChosen = () => heldCurrencyService.isChosen();

/** The user chose the cash currency (here or on another device), not a default. */
export function useHeldCurrencyChosen(): boolean {
  return useSyncExternalStore(subscribe, getChosen);
}
