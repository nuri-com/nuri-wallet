// The home's balance unit (see balanceUnitStore.ts) on device storage, and the
// hook screens read it with.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

import { BalanceUnitStore } from "./balanceUnitStore";

export const balanceUnitService = new BalanceUnitStore(AsyncStorage);

const subscribe = (listener: () => void) => balanceUnitService.subscribe(() => listener());
const getSnapshot = () => balanceUnitService.isBitcoin();

/** True while the home writes balances in bitcoin; re-renders on a change. */
export function useBalanceInBitcoin(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot);
}
