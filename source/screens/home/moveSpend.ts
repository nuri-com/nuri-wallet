// What a move actually spends, which is not always what was typed.
//
// A priced move states its own cost: the quote's `sendAmount` is the figure
// that has to fit, fees included. An UNPRICED move normally spends exactly the
// typed amount, because the two rails are one asset and the transfer is plain.
//
// arkade -> onchain is the exception, and it is unpriced: it is a collaborative
// exit (offboard) for every amount (swapkit #467), which costs the operator's
// exit fees on top. The send screen reserves the same for a Bitcoin-address
// recipient; both entry points have to agree.

import type { SwapAmountBounds } from "../../services/swapkit/SwapAmountBounds";

export type MoveSpendInput = {
  /** Sats the user typed, expressed on the source side. */
  sourceAmount: number;
  /** The accepted quote's spend, when this move has a price. */
  quotedSendAmount?: number | null;
  /** Rail keys, so only arkade -> onchain reserves the exit's fees. */
  fromKey?: string | null;
  toKey?: string | null;
  /** What the exit takes out of Arkade for an amount, or null while its cost
   * is unknown (the exit re-checks before the passkey). */
  exitSpend?: ((sats: number) => number) | null;
};

/**
 * What a move typed on the SOURCE side actually takes out of it. The keypad
 * holds at most the rail's own precision (cents, or whole sats) and the source
 * states its balance rounded to it, so a balance of 0.995018 reads "1.00" and
 * the user types 1. That figure IS "all of it": the move then takes the exact
 * balance, every decimal, instead of refusing 1 > 0.995018 or leaving dust.
 * Any other figure is taken as typed.
 */
export function moveSourceAmount(input: {
  typed: number;
  available?: number | null;
  whole: boolean;
}): number {
  const { typed, available, whole } = input;
  if (!(typed > 0) || available == null || !(available > 0)) return typed;
  const scale = whole ? 1 : 100;
  return Math.round(typed * scale) === Math.round(available * scale) ? available : typed;
}

/**
 * Whether an exit of `sourceAmount` is more than the Lightning balance allows.
 * The exit's maximum spends every coin net of its fees, so an amount at or
 * under it plus its fee never exceeds the balance; an amount whose coins would
 * leave change the operator refuses costs `Infinity`. The source figure (the
 * balance less the node's change floor) is not the bound: spending everything
 * leaves no change (#2122).
 */
export function moveExitOverBalance(input: {
  sourceAmount: number;
  spendSats: number;
  exitMaxSats: number | null;
}): boolean {
  const { sourceAmount, spendSats, exitMaxSats } = input;
  if (!Number.isFinite(spendSats)) return true;
  return exitMaxSats !== null && sourceAmount > exitMaxSats;
}

/** Whether a move leaves Arkade by a collaborative exit: every arkade -> onchain move. */
export function moveExits(fromKey?: string | null, toKey?: string | null): boolean {
  return fromKey === "arkade" && toKey === "onchain";
}

/**
 * The bounds of a move that has no quote to state them. arkade -> onchain is a
 * collaborative exit, bound below by the operator's offboard floor
 * (`offboardMinSats`, read live). Any other unpriced pair states no band.
 */
export function moveTransferBounds(
  fromKey: string | null | undefined,
  toKey: string | null | undefined,
  offboardMinSats: number,
): SwapAmountBounds | null {
  if (!moveExits(fromKey, toKey)) return null;
  return { min: offboardMinSats, max: null };
}

/**
 * Whether the Move sheet must state the on-chain source net of the miner fee.
 * Every move out of the MuSig2 on-chain wallet is a PSBT that pays the deposit
 * (or the boarding output) AND the miner fee on top, whatever the destination:
 * arkade, the card, a stablecoin. Stating the raw balance as available let Max
 * (or any amount near it) pass the sheet and fail at the PSBT build with
 * "insufficient funds for fee" (#1341). The shared builder stays the authority;
 * this only keeps the sheet from offering an amount it cannot fund.
 */
export function moveReservesOnchainFee(fromKey?: string | null, toKey?: string | null): boolean {
  return fromKey === "onchain" && toKey != null && toKey !== "onchain";
}

/**
 * Whether the Move sheet must state the Arkade source less the node's VTXO
 * floor. Every move out of Arkade spends VTXOs (the swap's deposit, or the
 * collaborative exit) whose change has to stay at or above that floor, so
 * the whole balance minus less than the floor cannot go out. Stating the raw
 * balance let a move pass the sheet and be refused with "Max N available"
 * after the order was open (#1709). Same figure the send screen states.
 */
export function moveReservesArkadeChange(fromKey?: string | null, toKey?: string | null): boolean {
  return fromKey === "arkade" && toKey != null && toKey !== "arkade";
}

/**
 * Read the Ark node's VTXO floor for one opening of a move out of Arkade.
 * Every opening and route starts from unknown (`null`, which states the raw
 * balance): a floor read on an earlier opening is not proof of the current one,
 * and keeping it after a failed read made it a hard cap nothing re-checked.
 * An unreadable floor stays unknown, and an answer for a closed or changed
 * opening is dropped. Returns the effect cleanup.
 */
export function startMoveArkFloorRead(input: {
  active: boolean;
  read: () => Promise<number | null>;
  set: (floor: number | null) => void;
}): () => void {
  input.set(null);
  if (!input.active) return () => {};
  let cancelled = false;
  void input
    .read()
    .then((floor) => {
      if (!cancelled) input.set(floor);
    })
    .catch(() => {});
  return () => {
    cancelled = true;
  };
}

/**
 * The largest amount the source can be TYPED for, given what it may spend.
 * arkade -> onchain exits, and the exit's maximum is stated (the whole balance
 * net of its fees, no change to reserve). Every other move spends what was
 * typed (or what its quote states).
 */
export function moveSourceCeiling(input: {
  available: number | null | undefined;
  fromKey?: string | null;
  toKey?: string | null;
  exitMaxSats?: number | null;
}): number | null {
  const { available, fromKey, toKey, exitMaxSats } = input;
  if (available == null) return null;
  if (!moveExits(fromKey, toKey)) return available;
  return exitMaxSats ?? available;
}

/**
 * The figure the source balance has to cover.
 */
export function moveSpendAmount(input: MoveSpendInput): number {
  const typed = Number(input.sourceAmount) || 0;
  const quoted = Number(input.quotedSendAmount);
  // A price on the table always wins: it is the real cost, already grossed.
  if (Number.isFinite(quoted) && quoted > 0) return quoted;
  if (!moveExits(input.fromKey, input.toKey)) return typed;
  return input.exitSpend ? input.exitSpend(typed) : typed;
}
