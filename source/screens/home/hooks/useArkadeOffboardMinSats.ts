// The operator's offboard floor (`utxoMinAmount`), re-read each time `active`
// turns true (the sheets stay mounted while hidden). It moved from 3000 to 330
// sats without a release, so it is read live; until it answers, the fallback.
import { useEffect, useState } from "react";
import { ARKADE_BITCOIN_ONCHAIN_MIN_SEND_SATS } from "../../../config/constants";
import { getArkadeOnchainSendMinimumSats } from "../../../services/arkade/ArkadeSendService";

export function useArkadeOffboardMinSats(active: boolean): number {
  const [minSats, setMinSats] = useState(ARKADE_BITCOIN_ONCHAIN_MIN_SEND_SATS);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void getArkadeOnchainSendMinimumSats()
      .then((min) => {
        if (live && Number.isFinite(min) && min > 0) setMinSats(Math.trunc(min));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [active]);
  return minSats;
}
