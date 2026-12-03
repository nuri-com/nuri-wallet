import { PRF_SALT } from "../../config/constants";
import { WALLET_RP_ID } from "../../config/passkey";
import { bytesToBase64url, normalizePrfOutput, randomBytes, zeroize } from "../../lib/crypto";
import { logWithId } from "../../lib/OperationLogUtils";
import {
  adoptRecoveredWalletKeys,
  getEthereumAddress,
  isBiometricPromptDismissal,
} from "../../lib/secureKeyStorage";
import { isUserCancelledAuth } from "../../lib/support/isUserCancelledAuth";
import { authStateManager } from "./AuthStateService";
import { useExistingWalletPasskey } from "./PasskeyNativeModuleService";
import {
  deriveWalletRootsFromPrf,
  persistSwapKitHtlcRootsFromPrf,
  type PrfBootstrapResult,
} from "./PasskeyPrfWalletBootstrapService";

/**
 * "recovered" — the unlock entry was rebuilt and the session is open.
 * "wrong_wallet" — the ceremony produced a different wallet; nothing was written.
 * "cancelled" — the user dismissed the passkey prompt (or the platform refused it
 * as a not-allowed / cancelled ceremony). Nothing broke and nothing was written;
 * the same tap can simply be offered again.
 * "unavailable" — no passkey, no identity to verify against, or the ceremony or
 * the write failed. Nothing was written either way.
 */
export type WalletKeyRecoveryOutcome = "recovered" | "wrong_wallet" | "cancelled" | "unavailable";

/**
 * A declined passkey ceremony is not a recovery failure. Production reports
 * showed Android "authentication cancelled" (code 10) and web NotAllowedError
 * ending as "passkey recovery unavailable" plus a support dump, which told a
 * user who only closed the sheet that their wallet could not be recovered.
 */
function isCeremonyCancelled(error: unknown): boolean {
  return isUserCancelledAuth(error) || isBiometricPromptDismissal(error);
}

/** The part of a passkey ceremony recovery needs: the PRF it produced. */
export type WalletPasskeyPrfCeremony = () => Promise<{ prfB64: string }>;

/**
 * The passkey this device's wallet was created with. Both ways into recovery
 * bind the ceremony to it — the routed ceremony below and the lock screen's
 * inline WebView — so neither offers a different credential than the other.
 */
export function getWalletPasskeyCredIdHint(): string | undefined {
  return authStateManager.getState().walletPublicKeys?.walletPasskeyCredIdB64u?.trim() || undefined;
}

/** The routed ceremony: native PasskeyModule, the iOS WebView bridge, or the browser. */
const routedWalletPasskeyCeremony: WalletPasskeyPrfCeremony = () =>
  useExistingWalletPasskey(WALLET_RP_ID, PRF_SALT, getWalletPasskeyCredIdHint());

/**
 * The parameters for the lock screen's inline WebView ceremony — the same
 * rpId, PRF salt and credential binding as the routed ceremony, with a fresh
 * challenge for each arming (the WebView assertion needs one; the PRF does not
 * depend on it).
 */
export function inlineWalletPasskeyRequest(): {
  rpId: string;
  prfSalt: string;
  credIdB64u?: string;
  challengeB64u: string;
} {
  return {
    rpId: WALLET_RP_ID,
    prfSalt: PRF_SALT,
    credIdB64u: getWalletPasskeyCredIdHint(),
    challengeB64u: bytesToBase64url(randomBytes(32)),
  };
}

/**
 * A ceremony the iOS lock screen already ran in its own WebView (#2030),
 * shaped exactly like the bridge's outcome: a missing PRF fails the way
 * `WebAuthnPrfService` fails it, and a WebView error is rejected as the same
 * `Error(message)` the bridge rejects with — so a closed sheet
 * (`error:assertion:NotAllowedError:…`) still classifies as a cancel.
 */
export function webViewPrfCeremony(
  outcome: { prfB64u?: string } | { error: string },
): WalletPasskeyPrfCeremony {
  return async () => {
    if ("error" in outcome) throw new Error(outcome.error || "webauthn_prf_request_failed");
    if (!outcome.prfB64u) throw new Error("webauthn_prf_missing_prf_result");
    return { prfB64: outcome.prfB64u };
  };
}

/**
 * Rebuild the combined unlock entry from the passkey PRF.
 *
 * The Keychain is only a cache: both roots are derived deterministically from
 * the PRF, so a wallet whose unlock entry went missing (bootstrap interrupted
 * before the combined commit, a single-key restore that dropped it) or became
 * unreadable (biometric enrolment changed under BIOMETRY_CURRENT_SET, corrupt
 * payload) is not lost — it just needs the entry written again. Retrying the
 * same read never fixes any of those.
 *
 * Fails closed on identity: the derived EVM address must equal the public
 * address this device already stores, so a different passkey can never quietly
 * replace the wallet the user is signed into. Deletes nothing under any outcome.
 *
 * `ceremony` defaults to the routed passkey ceremony; the iOS lock screen
 * passes the outcome of the ceremony it hosted inline. Everything after the
 * PRF — the address check, the writes, the zeroizing — is shared by both.
 */
export async function recoverWalletKeysFromPasskey(
  ceremony: WalletPasskeyPrfCeremony = routedWalletPasskeyCeremony,
): Promise<WalletKeyRecoveryOutcome> {
  // The wallet this device is signed into. Without it there is nothing to check
  // the ceremony against, and overwriting the unlock entry unverified could
  // point the app at a different wallet entirely.
  const expected = (await getEthereumAddress())?.trim().toLowerCase() ?? "";
  if (!expected) {
    logWithId("🔐 KeyRecovery", "no stored address to verify against");
    return "unavailable";
  }

  let derived: PrfBootstrapResult | null = null;
  let prf: Uint8Array | null = null;
  try {
    const result = await ceremony();
    prf = normalizePrfOutput(result.prfB64 || "");
    if (!prf.length) {
      logWithId("🔐 KeyRecovery", "passkey returned an empty PRF");
      return "unavailable";
    }
    // Side-effect-free on purpose: the user may pick any passkey in the
    // ceremony, and until the address matches, NOTHING derived from it may
    // reach storage. bootstrapWalletFromPrf would already have written this
    // wallet's SwapKit HTLC roots by the time it returned an address to check.
    derived = deriveWalletRootsFromPrf(prf);
    if (derived.ethereumAddress.trim().toLowerCase() !== expected) {
      logWithId("🔐 KeyRecovery", "passkey belongs to a different wallet");
      return "wrong_wallet";
    }
    await adoptRecoveredWalletKeys(derived.bitcoinPrivateKey, derived.ethereumPrivateKey);
    // Confirmed the same wallet, so its roots are the ones already on disk —
    // rewriting them is idempotent, and repairs them if this recovery was
    // triggered by storage that lost more than the unlock entry.
    await persistSwapKitHtlcRootsFromPrf(prf);
    logWithId("🔐 KeyRecovery", "unlock entry rebuilt from passkey");
    return "recovered";
  } catch (error: unknown) {
    // Only a ceremony that never produced a PRF can be a cancel: once `prf` is
    // set the failure is in derivation or the write, which is a real failure.
    if (!prf && isCeremonyCancelled(error)) {
      logWithId("🔐 KeyRecovery", "passkey ceremony cancelled");
      return "cancelled";
    }
    logWithId("🔐 KeyRecovery", "passkey recovery failed", {
      err: error instanceof Error ? error.message : String(error),
    });
    return "unavailable";
  } finally {
    if (prf) zeroize(prf);
    if (derived) {
      zeroize(derived.bitcoinPrivateKey);
      zeroize(derived.ethereumPrivateKey);
    }
  }
}
