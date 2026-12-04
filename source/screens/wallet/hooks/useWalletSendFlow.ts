// screens/wallet/hooks/useWalletSendFlow.ts
// The Euro/Dollar transfer sheet's opening: the address it pays, an amount the
// code asked for, and which balance pays. The send flow decides those and
// opens the sheet at once, on top of the screen it came from, so nothing in
// between shows through.
//
// It owns no data: the amounts, balances and the actual transfer stay in the
// modal and the services it calls.
import { useCallback, useState } from "react";

import { isValidEvmAddress } from "../../../lib/validation";

export type WalletSendOpening = {
  rail: "wallet" | "dollar";
  address?: string;
  amount?: string | null;
};

export function useWalletSendFlow() {
  const [isSendToWalletVisible, setIsSendToWalletVisible] = useState(false);
  const [sendToWalletAddress, setSendToWalletAddress] = useState<string | null>(null);
  const [sendToWalletAmount, setSendToWalletAmount] = useState<string | null>(null);
  // Which balance pays. Part of the same opening as the address and amount:
  // set only when the sheet opens, cleared with it.
  const [sendToWalletRail, setSendToWalletRail] = useState<"wallet" | "dollar" | null>(null);

  /** Open the sheet on this recipient. False (nothing opens) for an invalid address. */
  const open = useCallback((opening: WalletSendOpening): boolean => {
    const address = opening.address?.trim() ?? null;
    if (!(address && isValidEvmAddress(address))) return false;
    setSendToWalletAddress(address);
    setSendToWalletAmount(opening.amount ?? null);
    setSendToWalletRail(opening.rail);
    setIsSendToWalletVisible(true);
    return true;
  }, []);

  /**
   * Close every sheet this flow owns. The app-wide reset (biometric lock, a
   * factory reset, a deep link taking over) has to leave nothing open, with
   * no recipient or amount left in it.
   */
  const closeAll = useCallback(() => {
    setIsSendToWalletVisible(false);
    setSendToWalletAddress(null);
    setSendToWalletAmount(null);
    setSendToWalletRail(null);
  }, []);

  return {
    open,
    closeAll,
    isSendToWalletVisible,
    setIsSendToWalletVisible,
    sendToWalletAddress,
    setSendToWalletAddress,
    sendToWalletAmount,
    setSendToWalletAmount,
    sendToWalletRail,
    setSendToWalletRail,
  };
}
