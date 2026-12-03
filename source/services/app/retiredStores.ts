import AsyncStorage from "@react-native-async-storage/async-storage";

// Stores of features the app no longer has: Mercuryo purchases (buying was
// removed) and the pre-v2 SwapKit card top-up rows that lived beside them. A
// row an older version left there has no code that could ever finish it, so it
// is deleted instead of being shown as pending forever.
export const RETIRED_STORAGE_KEYS = ["@nuri:pending_purchases:v1", "@nuri:mercuryo_orders:v1"];

export async function dropRetiredStores(): Promise<void> {
  await AsyncStorage.multiRemove(RETIRED_STORAGE_KEYS);
}
