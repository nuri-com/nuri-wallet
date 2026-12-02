// lib/send/sendSuccessReport.ts
// What an amount screen reports when its send succeeds, for the host's
// "Save as contact". A Lightning send closes its screen at the passkey approval
// and succeeds later: that late success still reports the attempt it was
// confirmed with, marked `afterClose` so the host saves without touching the
// screens open by then. A send confirmed without an attempt reports nothing
// late (the host has nothing to do for it). Pure.

export type SendSuccessReport = { txId: string; saveToken?: number; afterClose?: boolean };

type SendResult = { txid?: string | null; paymentHash?: string | null; kind: string };

const idOf = (result: SendResult): string => result.txid || result.paymentHash || result.kind;

/** The success report of a send whose screen is still open. */
export function openSendSuccess(txId: string, saveToken?: number): SendSuccessReport {
  return { txId, ...(saveToken != null ? { saveToken } : {}) };
}

/** The success report of a send whose screen already closed, or null when there is none to make. */
export function closedSendSuccess(
  result: SendResult,
  saveToken: number | undefined,
): SendSuccessReport | null {
  if (saveToken == null) return null;
  return { txId: idOf(result), saveToken, afterClose: true };
}
