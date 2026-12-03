// Binds the exit cost read (ArkadeSendService.readArkadeExitCost) to React.
import { useEffect, useState } from "react";
import { readArkadeExitCost } from "./ArkadeSendService";
import type { ArkadeExitCost } from "./internal/exitCost";

/** Wait before a failed read is tried again, while the sheet stays open. */
export const EXIT_COST_RETRY_MS = 5_000;

/**
 * Reads the exit cost and hands every answer to `onCost`; a failed read (null)
 * is tried again every `retryMs` until one answers or the returned stop is
 * called, so a passing network or operator error never leaves a review waiting
 * for good (#2122). Nothing reaches `onCost` after stop.
 */
export function watchExitCost(
  read: () => Promise<ArkadeExitCost | null>,
  onCost: (cost: ArkadeExitCost | null) => void,
  retryMs = EXIT_COST_RETRY_MS,
): () => void {
  let live = true;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const attempt = () => {
    void read().then((next) => {
      if (!live) return;
      onCost(next);
      if (next === null) retry = setTimeout(attempt, retryMs);
    });
  };
  attempt();
  return () => {
    live = false;
    if (retry) clearTimeout(retry);
  };
}

/**
 * What an exit from the Arkade balance costs, re-read each time `active` turns
 * true (the sheets stay mounted while hidden) or `refreshKey` changes (an exit
 * refused as repriced). Null until it answers or while it cannot be read (and
 * retried meanwhile, see `watchExitCost`); a closed sheet drops a late answer.
 */
export function useArkadeExitCost(active: boolean, refreshKey = 0): ArkadeExitCost | null {
  const [cost, setCost] = useState<ArkadeExitCost | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey asks for a fresh read
  useEffect(() => {
    if (!active) return;
    setCost(null);
    return watchExitCost(readArkadeExitCost, setCost);
  }, [active, refreshKey]);
  return cost;
}
