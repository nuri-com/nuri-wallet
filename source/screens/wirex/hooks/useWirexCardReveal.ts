// screens/wirex/hooks/useWirexCardReveal.ts
// The reveal state behind WirexCardDetailsModal: which tab the sheet opens on,
// whether it is open, and which card's details it shows. Extracted from its
// screen so every surface that opens that sheet drives it identically.
//
// SECURITY: no card data exists here. Card number, expiry and CVV are drawn by
// Wirex's PCI SDK inside its own rows (#2070); this hook only names the card.
// The SDK's tokens live in wirexService.cardSdk and are dropped when the rows
// unmount. A failure from rows that already unmounted never fires (they cancel
// on unmount), so it cannot close a newer reveal. Nothing here is ever logged.
//
// Only a real failure reaches support (#1448): a dismissed Face ID / passkey
// step closes the sheet quietly (cancelled), and a failure Wirex marks as
// temporary stays in the sheet with a retry button (the rows handle that).
import { useCallback, useState } from "react";
import { reportErrorToSupport } from "../../../lib/support/reportErrorToSupport";

export type WirexDetailsTab = "card" | "bank";

/** The card to reveal. */
export type WirexCardRevealTarget = { id: string };

export type WirexCardRevealState = {
  visible: boolean;
  initialTab: WirexDetailsTab;
  /** The card whose details the sheet shows through the SDK, or null. */
  revealCardId: string | null;
  /** Open on a tab WITHOUT showing details (bank tab, or a frozen card whose
   *  reveal Wirex would refuse; the sheet shows its unfreeze hint instead). */
  open: (tab: WirexDetailsTab) => void;
  /** Open on the card tab and show card number, expiry and CVV. */
  reveal: (target: WirexCardRevealTarget) => Promise<void>;
  /** The SDK could not show anything: close and tell support. */
  failed: (reason: string) => void;
  /** The user dismissed the step-up: close, report nothing. */
  cancelled: () => void;
  /** Close and drop the card. */
  close: () => void;
};

export function useWirexCardReveal(): WirexCardRevealState {
  const [visible, setVisible] = useState(false);
  const [initialTab, setInitialTab] = useState<WirexDetailsTab>("card");
  const [revealCardId, setRevealCardId] = useState<string | null>(null);

  const open = useCallback((tab: WirexDetailsTab) => {
    setInitialTab(tab);
    setVisible(true);
  }, []);

  const close = useCallback(() => {
    setVisible(false);
    setRevealCardId(null); // unmounts the SDK rows, which drops their tokens
  }, []);

  const reveal = useCallback(async (target: WirexCardRevealTarget) => {
    if (!target.id) return;
    setInitialTab("card");
    setRevealCardId(target.id);
    setVisible(true);
  }, []);

  const failed = useCallback(
    (reason: string) => {
      // No retry screen (#2008): the sheet closes and the support chat opens
      // with a plain report; the reason (codes only) goes to its silent dump.
      close();
      void reportErrorToSupport({
        error: new Error(reason),
        userMessage: "I tried to show my card details and they did not load.",
      }).catch(() => {});
    },
    [close],
  );

  return { visible, initialTab, revealCardId, open, reveal, failed, cancelled: close, close };
}
