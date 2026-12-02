// Binds the exit cost read (ArkadeSendService.readArkadeExitCost) to React.
import { useEffect, useState } from "react";
import { readArkadeExitCost } from "./ArkadeSendService";
import type { ArkadeExitCost } from "./internal/exitCost";

/**
 * What an exit from the Arkade balance costs, re-read each time `active` turns
 * true (the sheets stay mounted while hidden) or `refreshKey` changes (an exit
 * refused as repriced). Null until it answers or while it cannot be read; a
 * closed sheet drops a late answer.
 */
export function useArkadeExitCost(active: boolean, refreshKey = 0): ArkadeExitCost | null {
  const [cost, setCost] = useState<ArkadeExitCost | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey asks for a fresh read
  useEffect(() => {
    if (!active) return;
    let live = true;
    setCost(null);
    void readArkadeExitCost().then((next) => {
      if (live) setCost(next);
    });
    return () => {
      live = false;
    };
  }, [active, refreshKey]);
  return cost;
}
