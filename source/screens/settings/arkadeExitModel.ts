// Text and state the emergency withdrawal screen shows, from pure inputs.
import { t } from "../../lib/i18n";
import type { ArkadeExitCoinView } from "../../services/arkade/ArkadeExitService";
import type { ExitProgress } from "../../services/arkade/internal/exitProgress";

const K = "screen.ArkadeExit";
const DAY_SECONDS = 86_400;

export function exitDate(unixSec: number, locale: string): string {
  return new Date(unixSec * 1000).toLocaleDateString(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Whole days from `nowSec` until `atSec`, rounded up, never below 0. */
export function daysUntil(atSec: number, nowSec: number): number {
  return Math.max(0, Math.ceil((atSec - nowSec) / DAY_SECONDS));
}

export function exitStatusLine(progress: ExitProgress, locale: string): string {
  switch (progress.status) {
    case "sending":
      return t(`${K}.status_sending`, {
        done: String(Math.min(progress.stepsConfirmed + 1, Math.max(progress.stepsTotal, 1))),
        total: String(Math.max(progress.stepsTotal, 1)),
      });
    case "landed":
      return t(`${K}.status_landed`);
    case "waiting":
      return progress.waitingUntilMs === null
        ? t(`${K}.status_finishing`)
        : t(`${K}.status_waiting`, { date: exitDate(progress.waitingUntilMs / 1000, locale) });
    case "finishing":
      return t(`${K}.status_finishing`);
    case "done":
      return t(`${K}.status_done`);
    case "failed":
      return t(`${K}.status_failed`);
  }
}

/** One coin's lines: going onchain, paid, or when each payout path opens. */
export function exitCoinLines(coin: ArkadeExitCoinView, nowSec: number, locale: string): string[] {
  if (coin.paidTxid) return [t(`${K}.coinPaid`)];
  if (coin.nuriReadyAtSec === null || coin.aloneReadyAtSec === null) {
    return [t(`${K}.coinWaiting`)];
  }
  const nuri =
    nowSec >= coin.nuriReadyAtSec
      ? t(`${K}.coinNuriReady`)
      : t(`${K}.coinNuri`, { date: exitDate(coin.nuriReadyAtSec, locale) });
  const alone =
    nowSec >= coin.aloneReadyAtSec
      ? t(`${K}.coinAloneReady`)
      : t(`${K}.coinAlone`, { date: exitDate(coin.aloneReadyAtSec, locale) });
  return [nuri, alone];
}

export type ExitPayoutReadiness = {
  nuriReady: boolean;
  aloneReady: boolean;
  /** When to come back for the next path that is not open yet. */
  comeBack: string | null;
};

export function exitPayoutReadiness(
  coins: ArkadeExitCoinView[],
  nowSec: number,
  locale: string,
): ExitPayoutReadiness {
  const open = coins.filter((coin) => !coin.paidTxid);
  const nuriAt = open.map((c) => c.nuriReadyAtSec).filter((v): v is number => v !== null);
  const aloneAt = open.map((c) => c.aloneReadyAtSec).filter((v): v is number => v !== null);
  const nuriReady = nuriAt.some((at) => nowSec >= at);
  const aloneReady = aloneAt.some((at) => nowSec >= at);
  let comeBack: string | null = null;
  if (!nuriReady && !aloneReady && nuriAt.length > 0 && aloneAt.length > 0) {
    const nextNuri = Math.min(...nuriAt);
    const nextAlone = Math.min(...aloneAt);
    comeBack = t(`${K}.comeBack`, {
      date: exitDate(nextNuri, locale),
      days: String(daysUntil(nextNuri, nowSec)),
      aloneDate: exitDate(nextAlone, locale),
    });
  } else if (!aloneReady && aloneAt.length > 0) {
    const nextAlone = Math.min(...aloneAt);
    comeBack = t(`${K}.comeBackAlone`, {
      date: exitDate(nextAlone, locale),
      days: String(daysUntil(nextAlone, nowSec)),
    });
  }
  return { nuriReady, aloneReady, comeBack };
}
