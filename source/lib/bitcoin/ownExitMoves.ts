// A Lightning to Onchain move is one movement, though both histories list it
// (#2124): the Arkade history states the exit (what left, fees included) and the
// onchain history the receipt at the wallet's own address (what arrived). The
// combined history shows it once, as a move between the two balances.
//
// Paired on the exact shared id only: the Arkade exit row's onchain
// transaction (`exitTxid`) equals the txid of an onchain row that is a RECEIPT
// at one of the wallet's own addresses. An exit to someone else has no such
// receipt and stays a send; a receipt no exit names stays a receipt.

import type { UnifiedTransaction } from "../../services/arkade/ArkadeTransactionHistoryService";
import type { LegacyOnchainTx } from "../../services/bitcoin/BitcoinTransactionsService";
import { classifyTransaction } from "./convert";

export type OwnExitMove = {
  exit: UnifiedTransaction;
  receipt: LegacyOnchainTx;
  /** What left the Lightning balance, fees included. */
  sentSats: number;
  /** What arrived on the onchain balance. */
  receivedSats: number;
  /** The difference: the exit's fees. */
  feeSats: number;
  /** Until the onchain transaction confirms. */
  pending: boolean;
};

const norm = (value: string | null | undefined) =>
  String(value || "")
    .trim()
    .toLowerCase();

export function pairOwnExits(
  arkade: readonly UnifiedTransaction[],
  onchain: readonly LegacyOnchainTx[],
  ownAddresses: readonly string[],
): { moves: OwnExitMove[]; arkade: UnifiedTransaction[]; onchain: LegacyOnchainTx[] } {
  const own = new Set(ownAddresses.map(norm).filter(Boolean));
  const receipts = new Map<string, LegacyOnchainTx>();
  for (const entry of onchain) {
    const txid = norm(entry.tx?.txid);
    if (!txid || receipts.has(txid) || !own.has(norm(entry.address))) continue;
    if (!classifyTransaction(entry.tx, entry.address).isIncoming) continue;
    receipts.set(txid, entry);
  }
  const moves: OwnExitMove[] = [];
  const paired = new Set<string>();
  const arkadeLeft: UnifiedTransaction[] = [];
  for (const row of arkade) {
    const txid = norm(row.exitTxid);
    const receipt =
      txid && row.type === "sent" && !paired.has(txid) ? receipts.get(txid) : undefined;
    if (!receipt) {
      arkadeLeft.push(row);
      continue;
    }
    paired.add(txid);
    const receivedSats = Math.max(
      0,
      Math.trunc(classifyTransaction(receipt.tx, receipt.address).amountSats || 0),
    );
    const sentSats = Math.max(receivedSats, Math.trunc(row.amountSats || 0));
    moves.push({
      exit: row,
      receipt,
      sentSats,
      receivedSats,
      feeSats: sentSats - receivedSats,
      pending: receipt.tx?.status?.confirmed !== true,
    });
  }
  // Only the paired receipt goes: any other row of that transaction is money
  // in its own right.
  const used = new Set<LegacyOnchainTx>(moves.map((move) => move.receipt));
  return {
    moves,
    arkade: arkadeLeft,
    onchain: onchain.filter((entry) => !used.has(entry)),
  };
}
