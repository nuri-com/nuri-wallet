// screens/wirex/hooks/useWirexAppleWallet.ts
// The manual "Add to Apple Wallet" helper behind WirexAppleWalletModal. Wirex
// has no in-app provisioning, so the sheet shows the card through Wirex's PCI
// SDK rows (#2070), where the user copies the number, and deep-links to the
// Wallet app. Extracted from its screen so every surface offering the button
// drives it identically.
//
// SECURITY: no card data exists here: the app cannot read the number, so it no
// longer copies it for the user; the copy runs inside the SDK row. Nothing here
// is logged.
import { useCallback, useState } from "react";
import { Linking, Platform } from "react-native";

/**
 * Where "open the wallet app" goes. Apple's wallet answers a scheme; Google's is
 * reached through its own https address, which opens the installed app and
 * otherwise lands on the web page that explains it; either way the number the
 * user copied in the sheet is on the clipboard.
 *
 * A PWA reports `web` on both phones, so the platform is read from the browser
 * there rather than from React Native.
 */
function walletAppUrl(): string {
  const APPLE = "wallet://";
  const GOOGLE = "https://wallet.google.com/";
  if (Platform.OS === "ios") return APPLE;
  if (Platform.OS === "android") return GOOGLE;
  const agent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /iPhone|iPad|iPod/i.test(agent) ? APPLE : GOOGLE;
}

export type WirexAppleWalletState = {
  visible: boolean;
  /** The card the sheet shows, or null. */
  cardId: string | null;
  /** Show `cardId` and the manual steps. */
  open: (cardId: string) => void;
  /** Deep-link into the Wallet app. */
  openWalletApp: () => Promise<void>;
  close: () => void;
};

export function useWirexAppleWallet(): WirexAppleWalletState {
  const [cardId, setCardId] = useState<string | null>(null);

  const open = useCallback((id: string) => {
    if (id) setCardId(id);
  }, []);

  const openWalletApp = useCallback(async () => {
    try {
      await Linking.openURL(walletAppUrl());
    } catch {}
  }, []);

  // Unmounts the SDK rows, which drops their tokens.
  const close = useCallback(() => setCardId(null), []);

  return { visible: cardId !== null, cardId, open, openWalletApp, close };
}
