// Prod-tier LNURL service for Arkade. Exposes the public lnurl status +
// username-claim surface used by the wallet UI. Cross-cutting helpers
// (emitTrace, truncateForLog, getOrCreateArkadeIdentity, getArkadeLnurlAssertion)
// are imported from services/arkade/internal/. The in-memory + persisted
// snapshot cache moved to services/arkade/internal/lnurlStatusCache.ts so
// internal receive-flow modules can read the snapshot without re-introducing
// the prod→internal→prod cycle flagged on PR #546.
// Emits EventBus event "arkade:lnurl:status" (payload ArkadeLnurlStatus) from
// hydrateArkadeLnurlStatus() during Bitcoin startup so the app can show
// the Lightning receive address before Receive is opened. Public receive
// metadata only — no secrets or assertion bytes.

import { consumePendingReferrer, getPendingReferrer } from "../../lib/referral/pendingReferrer";
import { syncInviteContacts } from "../referral/inviteContactSync";
import { getBitcoinAddress, getEthereumAddress } from "../../lib/secureKeyStorage";
import { authStateManager } from "../auth/AuthStateService";
import { EventBus } from "../events/AppEventBusService";
import {
  arkadeInfo,
  arkadeLnurlRegister,
  arkadeLnurlSetProfile,
  arkadeLnurlStatus,
} from "./ArkadeApiService";
import {
  getArkadeWalletSummarySnapshot,
  getLastGoodArkadeWalletSummarySnapshot,
} from "./ArkadeWalletService";
import { receiveOwnerCredId, signEvmBindingIfUnlocked } from "./internal/evmBindingSignature";
import { getArkadeLnurlAssertion, getOrCreateArkadeIdentity } from "./internal/identity";
import { emitTrace } from "./internal/logging";
import {
  getArkadeLnurlStatusSnapshot,
  readCachedLnurlStatus,
  resetArkadeLnurlCache,
  toLnurlStatus,
  writeCachedLnurlStatus,
} from "./internal/lnurlStatusCache";
import type { ArkadeLnurlStatus } from "./types/lnurl";

export {
  getArkadeLnurlStatusSnapshot,
  readCachedLnurlStatus,
  resetArkadeLnurlCache,
  toLnurlStatus,
};

// Locally known payment-link profile addresses, all read without biometrics:
// EVM + BTC from the public keychain slots, arkade from the in-memory wallet
// summary snapshot (null until the wallet summary has loaded once).
// Deliberately excludes partner/Wirex email so Arkade profiles stay pseudonymous.
async function getLocalProfileAddresses(): Promise<{
  evmAddress: string | null;
  btcAddress: string | null;
  arkadeAddress: string | null;
}> {
  const [evmAddress, btcAddress] = await Promise.all([getEthereumAddress(), getBitcoinAddress()]);
  const summary = getArkadeWalletSummarySnapshot() || getLastGoodArkadeWalletSummarySnapshot();
  return {
    evmAddress,
    btcAddress,
    arkadeAddress: summary?.arkAddress ? String(summary.arkAddress).toLowerCase() : null,
  };
}

type LnurlProfilePatch = {
  evm_address?: string;
  evm_address_signature?: string;
  arkade_address?: string;
  btc_address?: string;
};

// The set-profile patch of locally known addresses the given status is missing
// or has stale. Empty patch = nothing to sync (either the server is current or
// the missing values aren't known locally yet).
async function buildLnurlProfilePatch(status: ArkadeLnurlStatus): Promise<LnurlProfilePatch> {
  const local = await getLocalProfileAddresses();
  const patch: LnurlProfilePatch = {};
  if (local.evmAddress && status.evmAddress?.toLowerCase() !== local.evmAddress.toLowerCase()) {
    patch.evm_address = local.evmAddress;
  }
  if (local.arkadeAddress && status.arkadeAddress?.toLowerCase() !== local.arkadeAddress) {
    patch.arkade_address = local.arkadeAddress;
  }
  if (local.btcAddress && status.btcAddress?.toLowerCase() !== local.btcAddress) {
    patch.btc_address = local.btcAddress;
  }
  return patch;
}

/**
 * Whether a registered status is missing (or has stale) profile addresses that
 * are known locally, i.e. whether a live status fetch would run a set-profile
 * backfill. Used by the receive flow to decide if opening Receive may prompt
 * for the passkey (one-time backfill) instead of refreshing silently.
 */
export async function needsLnurlProfileSync(status: ArkadeLnurlStatus | null): Promise<boolean> {
  if (!status?.registered) return false;
  return Object.keys(await buildLnurlProfilePatch(status)).length > 0;
}

// exported for debug-tier use during migration
export function normalizeLnurlUsername(input: string): string {
  return String(input || "")
    .trim()
    .toLowerCase();
}

function persistVerifiedWalletUsername(status: ArkadeLnurlStatus | null | undefined): void {
  const username = status?.registered ? normalizeLnurlUsername(status.username || "") : "";
  if (!username) return;
  // IDENTITY INVARIANT: a verified wallet username belongs to authenticated
  // account state. The LNURL snapshot is a receive cache and may be cold, reset,
  // delayed or absent; losing that cache must NEVER erase the user's identity or
  // make Home degrade to "Welcome there!" again.
  void authStateManager.setWalletUsername(username).catch(() => {});
}

/**
 * The username the server holds for this wallet now, adopted when it differs
 * from the stored one (a server-side rename). The stored name and the cached
 * receive status are otherwise only written at signup or on a live status read,
 * so a renamed user would keep showing and sharing the old name. Asks the
 * public owner lookup (credential + signer key), never a passkey. Returns the
 * adopted username, or null when nothing changed or the lookup failed.
 */
export async function refreshWalletUsernameFromServer(): Promise<string | null> {
  try {
    const state = authStateManager.getState();
    const keys = state.walletPublicKeys;
    const credId = keys?.walletPasskeyCredIdB64u?.trim() || "";
    const clientPk33 = keys?.userExternal?.trim() || "";
    if (!credId || !clientPk33) return null;
    const info = await arkadeInfo({
      credIdB64u: credId,
      credPubkeyB64u: keys?.walletPasskeyCredPubkeyB64u,
      clientSignerPubkeyHex: clientPk33,
    });
    const serverName = normalizeLnurlUsername(info?.username || "");
    const stored = normalizeLnurlUsername(state.walletUsername || "");
    const cached = getArkadeLnurlStatusSnapshot() || (await readCachedLnurlStatus());
    const oldName = normalizeLnurlUsername(cached?.username || "");
    if (!serverName || (serverName === stored && (!oldName || oldName === serverName))) return null;
    // A logout or account switch meanwhile must not get this wallet's name.
    if (authStateManager.getState().walletPublicKeys?.walletPasskeyCredIdB64u !== credId)
      return null;
    if (cached && oldName && oldName !== serverName) {
      const swapName = (value: string | null, from: string, to: string): string | null =>
        value ? value.split(from).join(to) : value;
      const renamed: ArkadeLnurlStatus = {
        ...cached,
        username: serverName,
        lightningAddress: swapName(cached.lightningAddress, `${oldName}@`, `${serverName}@`),
        lnurlpUrl: swapName(cached.lnurlpUrl, `/${oldName}`, `/${serverName}`),
        callbackUrl: swapName(cached.callbackUrl, `/${oldName}`, `/${serverName}`),
      };
      writeCachedLnurlStatus(renamed);
      emitLnurlStatus(renamed);
    }
    if (serverName !== stored) {
      const saved = await authStateManager.setWalletUsername(serverName, credId);
      if (!saved) return null;
    }
    emitTrace({
      atMs: Date.now(),
      op: "lnurl_status",
      status: "username_renamed",
      detail: `from=${stored || "n/a"} to=${serverName}`,
    });
    return serverName;
  } catch {
    return null;
  }
}

/**
 * Like getArkadeLnurlStatusSnapshot but also tries the persisted AsyncStorage
 * cache when the in-memory singleton is empty (e.g. after process restart or
 * signOut+relogin). Use this when you want the username/address right after
 * boot without first triggering a live /arkade/lnurl/status fetch.
 */
export async function getArkadeLnurlStatusPersisted(): Promise<ArkadeLnurlStatus | null> {
  const status = getArkadeLnurlStatusSnapshot() || (await readCachedLnurlStatus());
  persistVerifiedWalletUsername(status);
  return status;
}

export async function getArkadeLnurlStatus(
  username?: string,
  options?: {
    allowPrompt?: boolean;
    reason?: string;
  },
): Promise<ArkadeLnurlStatus> {
  const normalized = normalizeLnurlUsername(username || "");
  const allowPrompt = options?.allowPrompt === true;
  const reason = options?.reason || "lnurl_status";
  // The account this read belongs to: invite contacts it finds are written only
  // while that account is still the signed-in one.
  const credId = authStateManager.getState().walletPublicKeys?.walletPasskeyCredIdB64u ?? null;
  const assertion = await getArkadeLnurlAssertion(reason, allowPrompt);
  if (!assertion) {
    const cached = await readCachedLnurlStatus();
    emitTrace({
      atMs: Date.now(),
      op: "lnurl_status",
      status: "skipped",
      detail: `username=${normalized || "auto"} reason=${reason} prompt=0 auth=cached_prf_only cached=${cached ? 1 : 0} why=no_cached_prf_auth`,
    });
    return cached || toLnurlStatus({});
  }
  emitTrace({
    atMs: Date.now(),
    op: "lnurl_status",
    status: "attempt",
    detail: `username=${normalized || "auto"} reason=${reason} prompt=${allowPrompt ? 1 : 0} auth=${allowPrompt ? "passkey_prf_assertion" : "cached_prf_assertion"}`,
  });
  const out = await arkadeLnurlStatus(assertion, normalized ? { username: normalized } : {});
  let status = toLnurlStatus(out);
  if (status.registered && status.username) {
    // Backfill any locally known profile address the server doesn't have yet
    // (or has stale). Only fields in the patch are updated server-side.
    let patch = await buildLnurlProfilePatch(status);
    if (patch.evm_address) {
      // The server takes an EVM address only with its signature (#183);
      // without an unlocked key it waits for a later sync.
      const signature = await signEvmBindingIfUnlocked(
        patch.evm_address,
        receiveOwnerCredId(await getOrCreateArkadeIdentity()),
      );
      if (signature) {
        patch.evm_address_signature = signature;
      } else {
        const { evm_address: _unsigned, ...rest } = patch;
        patch = rest;
      }
    }
    if (Object.keys(patch).length > 0) {
      try {
        const profile = await arkadeLnurlSetProfile(assertion, {
          username: status.username,
          ...patch,
        });
        // Prefer the server's echoed value, then the patch value we just
        // submitted (a server that omits an accepted field must not leave the
        // cache looking unsynced — that would re-prompt and resend the same
        // patch on every Receive open), then the previous status value.
        status = {
          ...status,
          evmAddress: profile.evm_address ?? patch.evm_address ?? status.evmAddress,
          // A new address is unproven until it is signed for.
          evmAddressVerified:
            profile.evm_address_verified ?? (patch.evm_address ? false : status.evmAddressVerified),
          arkadeAddress: profile.arkade_address ?? patch.arkade_address ?? status.arkadeAddress,
          btcAddress: profile.btc_address ?? patch.btc_address ?? status.btcAddress,
          email: profile.email ?? status.email,
        };
        emitTrace({
          atMs: Date.now(),
          op: "lnurl_profile_sync",
          status: "ok",
          detail: `username=${status.username} fields=${Object.keys(patch).join(",")}`,
        });
      } catch (error: unknown) {
        emitTrace({
          atMs: Date.now(),
          op: "lnurl_profile_sync",
          status: "failed",
          detail: `username=${status.username} fields=${Object.keys(patch).join(",")} error=${error instanceof Error ? error.name : "unknown"}`,
        });
      }
    }
  }
  writeCachedLnurlStatus(status);
  persistVerifiedWalletUsername(status);
  syncInviteContacts(
    status,
    () =>
      Boolean(credId) &&
      authStateManager.getState().walletPublicKeys?.walletPasskeyCredIdB64u === credId,
  );
  emitTrace({
    atMs: Date.now(),
    op: "lnurl_status",
    status: "ok",
    detail: `username=${status.username || "n/a"} registered=${status.registered ? 1 : 0} published=${status.hasPublishedInvoice ? 1 : 0}`,
  });
  return status;
}

// Guarded fast-paint emit: only broadcast a status that carries receive info, so
// the intermediate persisted snapshot can't flash an empty value before the live
// result. The final live status is emitted unconditionally by the caller.
function emitLnurlStatus(status: ArkadeLnurlStatus | null): void {
  if (!status || !(status.registered || status.lightningAddress)) return;
  try {
    EventBus.emit("arkade:lnurl:status", status);
  } catch {}
}

/** Commit the bootstrap-register response without another passkey assertion. */
export function cacheArkadeLnurlRegistration(response: unknown): ArkadeLnurlStatus {
  const status = toLnurlStatus({
    ...(response && typeof response === "object" ? response : {}),
    registered: true,
  });
  if (!status.username || !status.lightningAddress) {
    throw new Error("bootstrap username registration response invalid");
  }
  writeCachedLnurlStatus(status);
  persistVerifiedWalletUsername(status);
  emitLnurlStatus(status);
  return status;
}

/**
 * No-prompt startup hydration of LNURL receive status (#668). Reads the
 * persisted snapshot for an immediate paint, then attempts a silent live refresh
 * that reuses any primed PRF assertion (allowPrompt:false → never pops a passkey,
 * falls back to the persisted snapshot). Emits "arkade:lnurl:status" for each
 * resolved status. Best-effort: never throws.
 */
export async function hydrateArkadeLnurlStatus(): Promise<void> {
  try {
    const persisted = await getArkadeLnurlStatusPersisted();
    emitLnurlStatus(persisted);
    const live = await getArkadeLnurlStatus(undefined, {
      allowPrompt: false,
      reason: "startup_hydrate",
    });
    // Always broadcast the resolved live status — even an empty one. On an
    // in-process credential switch to an unregistered/cleared account the live
    // status is empty; emitting it (rather than dropping it via the guard) lets
    // a mounted screen clear the previous credential's stale Lightning
    // address instead of holding it until the next Receive refresh.
    try {
      EventBus.emit("arkade:lnurl:status", live);
    } catch {}
  } catch (e: unknown) {
    emitTrace({
      atMs: Date.now(),
      op: "lnurl_status",
      status: "skipped",
      detail: `reason=startup_hydrate why=hydrate_failed err=${e instanceof Error ? e.message : String(e)}`,
    });
  }
}

function isExpiredAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("http_401") && message.includes("token expired");
}

export async function claimArkadeLnurlUsername(username: string): Promise<ArkadeLnurlStatus> {
  const normalized = normalizeLnurlUsername(username);
  if (!/^[a-z0-9](?:[a-z0-9._-]{1,30}[a-z0-9])?$/.test(normalized)) {
    throw new Error("username must be 3-32 chars [a-z0-9._-]");
  }
  const identity = await getOrCreateArkadeIdentity();
  const [assertion, pubCtx, local, referrer] = await Promise.all([
    identity.getPrfSigningAssertion(false, "lnurl_register"),
    identity.getSigningPublicContext(),
    // Public cached addresses (no biometrics); register the ENS/payment-link
    // profile alongside the username. Nulls are fine — the server treats them
    // as optional and they are backfilled via lnurl/set-profile on the next
    // status fetch once known locally.
    getLocalProfileAddresses(),
    getPendingReferrer(),
  ]);
  emitTrace({
    atMs: Date.now(),
    op: "lnurl_register",
    status: "attempt",
    detail: `username=${normalized} evm=${local.evmAddress ? 1 : 0} ark=${local.arkadeAddress ? 1 : 0} btc=${local.btcAddress ? 1 : 0}`,
  });
  // The server takes an EVM address only with its signature (#183). Without
  // an unlocked key the address is left out and the next profile sync adds it.
  const evmAddressSignature = local.evmAddress
    ? await signEvmBindingIfUnlocked(local.evmAddress, receiveOwnerCredId(identity))
    : null;
  const payload = {
    username: normalized,
    client_pk33: pubCtx.clientPk33,
    aggregated_pk33: pubCtx.aggregatedPk33,
    ...(local.evmAddress && evmAddressSignature
      ? { evm_address: local.evmAddress, evm_address_signature: evmAddressSignature }
      : {}),
    ...(local.arkadeAddress ? { arkade_address: local.arkadeAddress } : {}),
    ...(local.btcAddress ? { btc_address: local.btcAddress } : {}),
    ...(referrer ? { referrer } : {}),
  };
  try {
    await arkadeLnurlRegister(assertion, payload);
  } catch (error) {
    if (!isExpiredAuthError(error)) throw error;
    // The reused passkey login expired on the server while the user sat on the
    // claim screen: ask for one fresh passkey prompt and claim again (#1377).
    emitTrace({
      atMs: Date.now(),
      op: "lnurl_register",
      status: "retry",
      detail: `username=${normalized} why=auth_expired`,
    });
    const fresh = await identity.getPrfSigningAssertion(true, "lnurl_register_auth_expired");
    await arkadeLnurlRegister(fresh, payload);
  }
  // The invite was sent with this claim; the server kept or ignored it.
  await consumePendingReferrer(referrer);
  emitTrace({
    atMs: Date.now(),
    op: "lnurl_register",
    status: "ok",
    detail: `username=${normalized}`,
  });
  return getArkadeLnurlStatus(normalized);
}
