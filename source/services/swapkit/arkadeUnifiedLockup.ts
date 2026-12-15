import { UnifiedHTLC } from "@arkade-os/sdk";
import { ripemd160 } from "@noble/hashes/legacy";
import { bytesToHex, hexToBytes } from "../../lib/bytes";

/**
 * The Arkade Intents Lightning send lockup: the unified HTLC (`unified-htlc-v1`), the only HTLC
 * @arkade-os/sdk 0.5.22 builds. SwapKit hands the wallet its public terms (swapkit
 * `src/arkade-unified-lockup.mjs` writes them); the wallet rebuilds the script from them and only
 * funds or refunds the address they derive.
 *
 * Roles for a send: the wallet is `sender` (refunds pay its refund address), the solver is
 * `receiver`. `refundWithoutReceiver` (wallet + operator, after `refundLocktime`) is the wallet's
 * way back.
 */
export const UNIFIED_HTLC_V1 = "unified-htlc-v1";

export type UnifiedLockupTerms = {
  contractVersion: typeof UNIFIED_HTLC_V1;
  /** x-only hex keys. */
  sender: string;
  receiver: string;
  operatorKey: string;
  /** RIPEMD160 of the invoice's payment hash, hex. */
  preimageHash: string;
  /** 32-byte P2TR programs, hex. */
  senderScript: string;
  receiverScript: string;
  refundLocktime: number;
  minClaimSat: bigint;
  claimFeeCapSat: bigint;
  claimDelay: number;
  jointRefundDelay: number;
  soloRefundDelay: number;
  /** The invoice's payment hash, hex: public, and bound through `preimageHash`. */
  paymentHash: string;
};

const hexField = (raw: Record<string, unknown>, field: string, bytes: number): string => {
  const value = String(raw[field] ?? "")
    .trim()
    .toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value)) {
    throw new Error(`arkade_intents lockup.${field} must be ${bytes}-byte hex`);
  }
  return value;
};

const wholeNumber = (raw: Record<string, unknown>, field: string): bigint => {
  const value = String(raw[field] ?? "");
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`arkade_intents lockup.${field} must be a whole number`);
  }
  return BigInt(value);
};

const secondsDelay = (raw: Record<string, unknown>, field: string): number => {
  const delay = raw[field] as { type?: unknown; value?: unknown } | undefined;
  const value = Number(delay?.value);
  if (delay?.type !== "seconds" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`arkade_intents lockup.${field} must be a seconds delay`);
  }
  return value;
};

/**
 * Parse and validate the lockup's public terms, failing closed. A lockup in any other format
 * (the retired VHTLC one included) is refused, so nothing is funded or refunded that this wallet
 * cannot rebuild.
 */
export function parseUnifiedLockupTerms(raw: Record<string, unknown>): UnifiedLockupTerms {
  if (raw?.contractVersion !== UNIFIED_HTLC_V1 || raw?.rail !== "arkade") {
    throw new Error("arkade_intents lockup is not an Arkade unified-htlc-v1 lockup");
  }
  const terms: UnifiedLockupTerms = {
    contractVersion: UNIFIED_HTLC_V1,
    sender: hexField(raw, "sender", 32),
    receiver: hexField(raw, "receiver", 32),
    operatorKey: hexField(raw, "operatorKey", 32),
    preimageHash: hexField(raw, "preimageHash", 20),
    senderScript: hexField(raw, "senderScript", 32),
    receiverScript: hexField(raw, "receiverScript", 32),
    refundLocktime: Number(wholeNumber(raw, "refundLocktime")),
    minClaimSat: wholeNumber(raw, "minClaimSat"),
    claimFeeCapSat: wholeNumber(raw, "claimFeeCapSat"),
    claimDelay: secondsDelay(raw, "claimDelay"),
    jointRefundDelay: secondsDelay(raw, "jointRefundDelay"),
    soloRefundDelay: secondsDelay(raw, "soloRefundDelay"),
    paymentHash: hexField(raw, "paymentHash", 32),
  };
  if (!Number.isSafeInteger(terms.refundLocktime) || terms.refundLocktime <= 0) {
    throw new Error("arkade_intents lockup.refundLocktime is invalid");
  }
  // The payment hash travels beside the terms; the lockup only binds its RIPEMD160.
  if (bytesToHex(ripemd160(hexToBytes(terms.paymentHash))) !== terms.preimageHash) {
    throw new Error("arkade_intents lockup.paymentHash does not match its preimageHash");
  }
  return terms;
}

/** The P2TR pkScript (hex) a refund of this lockup pays. */
export const unifiedRefundPkScriptHex = (terms: UnifiedLockupTerms): string =>
  `5120${terms.senderScript}`;

/** Rebuild the lockup script from its terms. */
export function unifiedLockupScript(
  terms: UnifiedLockupTerms,
): ReturnType<typeof UnifiedHTLC.script> {
  const seconds = (value: number) => ({ type: "seconds" as const, value: BigInt(value) });
  return UnifiedHTLC.script({
    rail: "arkade",
    sender: hexToBytes(terms.sender),
    receiver: hexToBytes(terms.receiver),
    operatorKey: hexToBytes(terms.operatorKey),
    preimageHash: hexToBytes(terms.preimageHash),
    refundLocktime: BigInt(terms.refundLocktime),
    claimDelay: seconds(terms.claimDelay),
    jointRefundDelay: seconds(terms.jointRefundDelay),
    soloRefundDelay: seconds(terms.soloRefundDelay),
    senderScript: hexToBytes(terms.senderScript),
    receiverScript: hexToBytes(terms.receiverScript),
    minClaimSat: terms.minClaimSat,
    claimFeeCapSat: terms.claimFeeCapSat,
  });
}
