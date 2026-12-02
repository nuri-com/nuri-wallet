// components/movePillShown.ts
// Which move states still raise the status pill. A move that is running (or
// just completed) is the home's history icon spinning (home.html: "the history
// icon becomes a spinner while something is in progress; nothing else on the
// home changes"), so a pill for it was a second and third pending circle on the
// same screen. The pill stays only where it is the one place to act: a move
// that needs the user, and a move that failed or was refunded (its tap opens
// the details and the support report).
import type { SwapKitV2MovePhase } from "../services/swapkit/SwapKitV2MoveStatus";

export function movePillShown(phase: SwapKitV2MovePhase): boolean {
  return phase === "action_required" || phase === "failed" || phase === "refunded";
}
