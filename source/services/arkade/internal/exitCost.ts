import { Estimator, type FeeInfo, toOffchainInputFeeParams } from "@arkade-os/sdk";
import { grossUpOffboardSats } from "./offboardGrossUp";

// What a collaborative exit (offboard) costs, from the operator's own fee
// programs in `/v1/info`. Two charges apply:
//
//   - per input: the operator prices each coin it settles. Since it dropped
//     its old refusal of freshly made coins, a coin with more than its
//     settlement gap left before expiry pays a share of its WHOLE value
//     (0.2% today), change included, and an older coin pays nothing;
//   - the onchain output (a flat 200 sats today).
//
// Both are read from the programs, never hardcoded, so a fee the operator
// changes reaches the app without a release.
//
// Because the input fee is charged on every coin settled, an exit left to the
// SDK (which then settles the whole balance) pays it on coins the payment does
// not need. The exit therefore names its coins: free ones first, then the
// fewest charged sats that still cover it.

export type ExitFeeCoin = Parameters<typeof toOffchainInputFeeParams>[0];

export type ArkadeExitCost<C extends ExitFeeCoin = ExitFeeCoin> = {
  feeInfo: FeeInfo;
  /** The coins an exit may spend, read as `Ramps.offboard` reads them. */
  coins: readonly C[];
  /** The smallest change output the operator accepts (`vtxoMinAmount`). */
  minChangeSats: number;
};

export type ExitCoinPick<C extends ExitFeeCoin> = {
  /** The coins to name in the exit; empty when none cover it. */
  coins: C[];
  /** What they deliver once each pays its input fee. */
  netSats: number;
  /** Their input fees. */
  inputFeesSats: number;
  /** Set when the coins cover the exit but only by leaving change the
   * operator refuses (above zero, under its floor) and no coin is left to lift
   * it: this much change. The exit cannot run at this amount. */
  dustChangeSats?: number;
};

type Priced<C> = { coin: C; value: number; fee: number };

function priced<C extends ExitFeeCoin>(coins: readonly C[], feeInfo: FeeInfo): Priced<C>[] {
  const estimator = new Estimator(feeInfo?.intentFee ?? {});
  const out: Priced<C>[] = [];
  for (const coin of coins) {
    const value = Number(coin.value);
    const fee = Number(estimator.evalOffchainInput(toOffchainInputFeeParams(coin)).satoshis);
    // A coin worth no more than its fee cannot fund anything (the SDK skips it).
    if (Number.isFinite(value) && Number.isFinite(fee) && fee < value) {
      out.push({ coin, value, fee });
    }
  }
  return out;
}

function sum<C extends ExitFeeCoin>(picked: Priced<C>[]): ExitCoinPick<C> {
  let netSats = 0;
  let inputFeesSats = 0;
  for (const p of picked) {
    netSats += p.value - p.fee;
    inputFeesSats += p.fee;
  }
  return { coins: picked.map((p) => p.coin), netSats, inputFeesSats };
}

/**
 * The coins an exit needing `neededSats` (the grossed-up amount) should spend:
 * every free coin first, then, while short, the smallest charged coin that
 * covers the rest on its own, else the largest charged coin and look again.
 * Change the operator would refuse (more than nothing, under `minChangeSats`)
 * takes one more coin, or swaps the last charged coin for one that leaves valid
 * change alone, whichever charges less. `coins` is empty when the wallet cannot
 * cover it.
 */
export function pickExitCoins<C extends ExitFeeCoin>(
  coins: readonly C[],
  feeInfo: FeeInfo,
  neededSats: number,
  minChangeSats = 0,
): ExitCoinPick<C> {
  const all = priced(coins, feeInfo);
  const free = all.filter((p) => p.fee === 0).sort((a, b) => b.value - a.value);
  const charged = all.filter((p) => p.fee > 0);
  const picked: Priced<C>[] = [];
  let net = 0;
  for (const p of free) {
    if (net >= neededSats) break;
    picked.push(p);
    net += p.value;
  }
  while (net < neededSats && charged.length > 0) {
    const rest = neededSats - net;
    let choice = -1;
    for (let i = 0; i < charged.length; i++) {
      const covers = charged[i].value - charged[i].fee >= rest;
      if (covers && (choice < 0 || charged[i].value < charged[choice].value)) choice = i;
    }
    if (choice < 0) {
      choice = 0;
      for (let i = 1; i < charged.length; i++) {
        if (charged[i].value > charged[choice].value) choice = i;
      }
    }
    const [p] = charged.splice(choice, 1);
    picked.push(p);
    net += p.value - p.fee;
  }
  const change = net - neededSats;
  if (change > 0 && change < minChangeSats) {
    const valid = (left: number) => left === 0 || left >= minChangeSats;
    const unpicked = [...free.filter((p) => !picked.includes(p)), ...charged];
    // Either add the cheapest coin that lifts the change over the floor...
    const extra = unpicked
      .filter((p) => valid(change + p.value - p.fee))
      .sort((a, b) => a.fee - b.fee || a.value - b.value)[0];
    // ...or swap the last charged coin for one that leaves valid change alone,
    // whichever charges less: adding settles (and pays for) both coins.
    const last =
      picked.length > 0 && picked[picked.length - 1].fee > 0 ? picked[picked.length - 1] : null;
    const without = last ? net - (last.value - last.fee) : net;
    const swap = last
      ? charged
          .filter(
            (p) =>
              without + p.value - p.fee >= neededSats &&
              valid(without + p.value - p.fee - neededSats),
          )
          .sort((a, b) => a.fee - b.fee || a.value - b.value)[0]
      : undefined;
    if (swap && last && (!extra || swap.fee - last.fee <= extra.fee)) {
      picked[picked.length - 1] = swap;
      net = without + swap.value - swap.fee;
    } else if (extra) {
      picked.push(extra);
      net += extra.value - extra.fee;
    } else {
      return { coins: [], netSats: 0, inputFeesSats: 0, dustChangeSats: change };
    }
  }
  if (net < neededSats) return { coins: [], netSats: 0, inputFeesSats: 0 };
  return sum(picked);
}

/** What the whole wallet can deliver into an exit once each coin pays its fee. */
export function exitBudgetSats(coins: readonly ExitFeeCoin[], feeInfo: FeeInfo): number {
  return sum(priced(coins, feeInfo)).netSats;
}

/**
 * What leaves the Arkade balance when an exit delivers exactly `sats` to
 * `address`: the amount, its onchain output fee and the input fees of the coins
 * it would spend. When the wallet cannot cover it, the amount plus every fee,
 * which is then more than the coins hold, so the caller refuses it. An amount
 * that would leave change the operator refuses can never run, so it costs
 * more than any balance.
 */
export function exitSpendSats(sats: number, address: string, cost: ArkadeExitCost): number {
  const gross = grossUpOffboardSats(sats, address, cost.feeInfo);
  const pick = pickExitCoins(cost.coins, cost.feeInfo, gross, cost.minChangeSats);
  if (pick.coins.length > 0) return gross + pick.inputFeesSats;
  if (pick.dustChangeSats !== undefined) return Number.POSITIVE_INFINITY;
  return gross + sum(priced(cost.coins, cost.feeInfo)).inputFeesSats;
}

/**
 * The most an exit can deliver to `address`: every coin, net of its input fee,
 * less the destination's output fee. It spends everything, so it leaves no
 * change and needs no change floor. Computed, not searched: the exit's cost is
 * not a rising curve (amounts that would leave refused change cannot run).
 */
export function exitMaxSats(address: string, cost: ArkadeExitCost): number {
  const budget = exitBudgetSats(cost.coins, cost.feeInfo);
  if (!(budget > 0)) return 0;
  let sats = budget - (grossUpOffboardSats(budget, address, cost.feeInfo) - budget);
  // The output fee follows the amount only through its size; settle it.
  while (sats > 0 && grossUpOffboardSats(sats, address, cost.feeInfo) > budget) sats -= 1;
  return Math.max(0, sats);
}

/** The exit would now take more than the user confirmed: refused before the passkey. */
export class ArkadeExitRepricedError extends Error {
  readonly debitSats: number;
  constructor(debitSats: number) {
    super("arkade_exit_repriced");
    this.name = "ArkadeExitRepricedError";
    this.debitSats = debitSats;
  }
}

export function isArkadeExitRepricedError(error: unknown): error is ArkadeExitRepricedError {
  return (
    error instanceof ArkadeExitRepricedError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "ArkadeExitRepricedError")
  );
}
