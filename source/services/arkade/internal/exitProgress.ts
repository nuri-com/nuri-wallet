// What the Settings exit shows while a prepared exit runs (#1627). Pure: the
// executor's events go in, the screen's state comes out. The chain is the only
// state an exit has, so a restart replays every step as "skipped" or
// "confirmed" and lands on the same picture.
import type { ExecutorEvent, ExitPackage } from "@arkade-os/sdk";

// "landed": every coin is onchain and no payout was pre-signed (two-step
// exits); the payout is the user's next step.
export type ExitRunStatus = "sending" | "landed" | "waiting" | "finishing" | "done" | "failed";

export type ExitProgress = {
  status: ExitRunStatus;
  /** Transactions that put the coins on Bitcoin, and how many are confirmed. */
  stepsTotal: number;
  stepsConfirmed: number;
  /** Final payouts to the destination. */
  sweepsTotal: number;
  sweepsConfirmed: number;
  /** When the last payout may be sent, once known (unix ms). */
  waitingUntilMs: number | null;
  /** The first failure, kept for the screen and support. */
  failure: string | null;
  confirmedSteps: number[];
  confirmedSweeps: number[];
  broadcastSweeps: number[];
};

export function initialExitProgress(pkg: ExitPackage): ExitProgress {
  const sweepsTotal = pkg.steps.filter((step) => step.kind === "sweep").length;
  return {
    status: "sending",
    stepsTotal: pkg.steps.length - sweepsTotal,
    stepsConfirmed: 0,
    sweepsTotal,
    sweepsConfirmed: 0,
    waitingUntilMs: null,
    failure: null,
    confirmedSteps: [],
    confirmedSweeps: [],
    broadcastSweeps: [],
  };
}

function withIndex(list: number[], index: number): number[] {
  return list.includes(index) ? list : [...list, index];
}

function statusOf(p: ExitProgress): ExitRunStatus {
  if (p.failure) return "failed";
  if (p.sweepsTotal > 0 && p.sweepsConfirmed >= p.sweepsTotal) return "done";
  if (p.broadcastSweeps.length > 0) return "finishing";
  if (p.sweepsTotal === 0 && p.stepsConfirmed >= p.stepsTotal) return "landed";
  if (p.stepsConfirmed >= p.stepsTotal && p.waitingUntilMs !== null) return "waiting";
  return "sending";
}

export function applyExitEvent(p: ExitProgress, event: ExecutorEvent): ExitProgress {
  let next = { ...p };
  if (event.status === "warning") return next;
  if (event.status === "failed") {
    next.failure = next.failure ?? (event.reason || "failed");
  } else if (event.kind === "sweep") {
    if (event.status === "waiting_csv" && typeof event.maturesAtTime === "number") {
      const at = event.maturesAtTime * 1000;
      next.waitingUntilMs = Math.max(next.waitingUntilMs ?? 0, at);
    } else if (event.status === "broadcast") {
      next.broadcastSweeps = withIndex(next.broadcastSweeps, event.stepIndex);
    } else if (event.status === "confirmed") {
      next.confirmedSweeps = withIndex(next.confirmedSweeps, event.stepIndex);
      next.broadcastSweeps = withIndex(next.broadcastSweeps, event.stepIndex);
    }
  } else if (
    event.status === "confirmed" ||
    // "skipped" with a txid = already onchain from an earlier run.
    (event.status === "skipped" && Boolean(event.txid))
  ) {
    next.confirmedSteps = withIndex(next.confirmedSteps, event.stepIndex);
  }
  next = {
    ...next,
    stepsConfirmed: next.confirmedSteps.length,
    sweepsConfirmed: next.confirmedSweeps.length,
  };
  return { ...next, status: statusOf(next) };
}

/** The executor finished its loop: every branch either paid out or failed. */
export function finishExitProgress(p: ExitProgress): ExitProgress {
  if (p.sweepsTotal === 0 && p.stepsConfirmed < p.stepsTotal && !p.failure) {
    const next = { ...p, failure: "exit_incomplete" };
    return { ...next, status: statusOf(next) };
  }
  if (p.failure || p.sweepsConfirmed >= p.sweepsTotal) return { ...p, status: statusOf(p) };
  const next = { ...p, failure: p.failure ?? "exit_incomplete" };
  return { ...next, status: statusOf(next) };
}
