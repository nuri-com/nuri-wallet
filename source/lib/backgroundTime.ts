import { NativeModules, Platform } from "react-native";

type BackgroundTimeNative = { begin: (key: string) => void; end: (key: string) => void };

const native: BackgroundTimeNative | null =
  Platform.OS === "ios"
    ? ((NativeModules as { BackgroundTimeModule?: BackgroundTimeNative }).BackgroundTimeModule ??
      null)
    : null;

let counter = 0;

/**
 * True when leaving the app right after signing is covered: iOS grants the
 * app about 30 seconds to finish sending and reporting a payment. False on a
 * build without the native module, on Android and on web, where a screen must
 * keep waiting for the send itself.
 */
export function backgroundTimeSupported(): boolean {
  return native != null;
}

/**
 * Keeps the app running for the rest of a payment if the user leaves it.
 * Returns the release, to call once the payment is out and reported (calling
 * it twice is fine). A no-op where the native module is missing.
 */
export function holdBackgroundTime(reason: string): () => void {
  if (!native) return () => {};
  counter += 1;
  const key = `${reason}:${Date.now()}:${counter}`;
  try {
    native.begin(key);
  } catch {
    return () => {};
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      native.end(key);
    } catch {}
  };
}
