// The emergency exit without Arkade and without Nuri (#1627): everything a
// fresh quote or a signed package needs comes from this device and from
// Bitcoin itself.
//
// - Coins: the VTXOs the wallet persisted, under the contracts it stored
//   (restored from Nostr after a device loss).
// - Tree transactions: the exit branches captured with their PSBTs (#1652).
// - Network: the configured node URL, read locally, never fetched.
// - Client key: the public half from the account's auth state; the private
//   half after a user-verified wallet-passkey assertion over a local
//   challenge, from the held key. Same ceremony on iOS, Android and web.
// - Chain: Esplora with failover.
//
// No wallet bootstrap, no Arkade node info, no Nuri auth call. The operator's
// indexer stays only as the last source for a branch this device lacks. The
// SDK fails the whole exit when any coin's chain cannot be read, so a coin
// without a captured branch is checked against the indexer first and left out
// (counted as skipped) when it cannot be read; after the first unreachable
// read the rest of those coins are left out without another request.
import * as musig2 from "@scure/btc-signer/musig2.js";
import {
  type Contract,
  type ExtendedVirtualCoin,
  getNetwork,
  isVtxoSpent,
  type NetworkName,
  type OnchainProvider,
  RestIndexerProvider,
  SingleKey,
  type Transaction,
  type Wallet,
} from "@arkade-os/sdk";
import { WALLET_RP_ID } from "../../../config/passkey";
import {
  base64urlToBytes,
  bytesToBase64url,
  bytesToHex,
  normalizeHex,
  randomBytes,
} from "../../../lib/bytes";
import { bytesToUtf8, zeroize } from "../../../lib/crypto";
import { getPrivateKey } from "../../../lib/secureKeyStorage";
import { authStateManager } from "../../auth/AuthStateService";
import { getWalletPasskeyAssertion } from "../../auth/PasskeyNativeModuleService";
import {
  ARKADE_CLIENT_RECOVERY_CONTRACT_TYPE,
  registerArkadeClientRecoveryContractHandler,
} from "../ArkadeClientRecoveryContract";
import { arkadeServerConfigService } from "../ArkadeServerConfigService";
import { buildArkadeOnchainProvider, resolveArkadeEsploraUrl } from "./esploraFailover";
import { getArkadeExitCaptureStorage } from "./exitCapture";
import { xOnlyFromCompressedPk33 } from "./exitKeys";
import type { StoredExitCoin } from "./exitPayout";
import { logArkadeWalletSignTrace } from "./logging";
import { getOnchainEsploraUrl, inferArkadeNetwork } from "./network";
import { getArkadeStorageAdapter } from "./storageAdapter";
import { truncateForLog } from "./utils";
import { getCachedArkadeWallet } from "./walletCache";

/** The account's client key (compressed) from auth state. No network. */
export async function storedClientPk33(): Promise<string> {
  await authStateManager.initialize();
  const pk33 = normalizeHex(
    String(authStateManager.getState().walletPublicKeys?.userExternal || ""),
  ).toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(pk33)) throw new Error("arkade client key unavailable");
  return pk33;
}

/** The client key's x-only half, for quotes. No prompt, no network. */
export async function offlineClientXOnlyHex(): Promise<string> {
  return xOnlyFromCompressedPk33(await storedClientPk33());
}

function assertLocalAssertion(
  assertion: { credIdB64u?: string; clientDataB64u: string; authDataB64u: string },
  credIdB64u: string,
  challengeB64u: string,
): void {
  const returned = String(assertion.credIdB64u || "").trim();
  if (returned && returned !== credIdB64u) throw new Error("wallet passkey credential mismatch");
  let clientData: { type?: unknown; challenge?: unknown };
  try {
    clientData = JSON.parse(bytesToUtf8(base64urlToBytes(assertion.clientDataB64u)));
  } catch {
    throw new Error("wallet passkey assertion unreadable");
  }
  const strip = (value: unknown) => String(value || "").replace(/=+$/, "");
  if (clientData.type !== "webauthn.get" || strip(clientData.challenge) !== strip(challengeB64u)) {
    throw new Error("wallet passkey assertion not for this exit");
  }
  const authData = base64urlToBytes(assertion.authDataB64u);
  // Flags byte after the 32-byte rpIdHash: UP (0x01) and UV (0x04) both set.
  if (authData.length < 37 || (authData[32] & 0x05) !== 0x05) {
    throw new Error("wallet passkey user verification missing");
  }
}

/**
 * The client key as a signing identity, without Nuri: one user-verified
 * wallet-passkey assertion over a local random challenge, then the held key,
 * checked against the account's client key.
 */
export async function offlineClientSigningIdentity(): Promise<SingleKey> {
  const pk33 = await storedClientPk33();
  const credIdB64u = String(
    authStateManager.getState().walletPublicKeys?.walletPasskeyCredIdB64u || "",
  ).trim();
  if (!credIdB64u) throw new Error("wallet credential missing");
  const challengeB64u = bytesToBase64url(randomBytes(32));
  const assertion = await getWalletPasskeyAssertion({
    rpId: WALLET_RP_ID,
    challengeB64u,
    credIdB64u,
  });
  assertLocalAssertion(assertion, credIdB64u, challengeB64u);
  const priv = await getPrivateKey("bitcoin");
  try {
    if (bytesToHex(musig2.IndividualPubkey(priv)).toLowerCase() !== pk33) {
      throw new Error("client held key/public key mismatch with auth state");
    }
    logArkadeWalletSignTrace("client_exit_key_ready", {
      source: "local_passkey_assertion",
      client_pk: truncateForLog(pk33, 18),
      expected_next: "offline_exit_prepare",
    });
    return SingleKey.fromPrivateKey(priv.slice());
  } finally {
    zeroize(priv);
  }
}

/** The network the wallet runs on, from the configured node URL. No fetch. */
export function offlineExitNetworkName(): NetworkName {
  return inferArkadeNetwork(arkadeServerConfigService.getArkadeNodeUrl()) as NetworkName;
}

/** Bitcoin transport for the exit: the live wallet's when up, else Esplora with failover. */
export async function exitOnchainProvider(networkName: NetworkName): Promise<OnchainProvider> {
  const live = getCachedArkadeWallet()?.onchainProvider;
  if (live) return live;
  const provider = buildArkadeOnchainProvider(
    await resolveArkadeEsploraUrl(getOnchainEsploraUrl(networkName)),
  );
  if (!provider) throw new Error("bitcoin transport unavailable");
  return provider;
}

function isRecoveryOnly(contract: Contract): boolean {
  return (contract as { metadata?: { recoveryOnly?: unknown } }).metadata?.recoveryOnly === true;
}

/** Every unspent coin this device stored, under the contracts it stored. */
export async function storedExitVtxos(): Promise<ExtendedVirtualCoin[]> {
  const { contractRepository, walletRepository } = getArkadeStorageAdapter();
  const contracts = await contractRepository.getContracts();
  const seen = new Set<string>();
  const out: ExtendedVirtualCoin[] = [];
  for (const contract of contracts) {
    if (isRecoveryOnly(contract) || !contract.address) continue;
    for (const vtxo of await walletRepository.getVtxos(contract.address)) {
      const outpoint = `${vtxo.txid}:${vtxo.vout}`;
      if (vtxo.script !== contract.script || seen.has(outpoint)) continue;
      if (isVtxoSpent(vtxo) || (vtxo as { isUnrolled?: boolean }).isUnrolled) continue;
      seen.add(outpoint);
      out.push(vtxo);
    }
  }
  return out;
}

/**
 * What a later payout needs for each stored coin, by `txid:vout`: its value,
 * its script and its contract's params. Read when the exit starts, because
 * once a coin is onchain the wallet stops listing it as spendable.
 */
export async function storedExitCoinsByOutpoint(): Promise<Map<string, StoredExitCoin>> {
  const { contractRepository, walletRepository } = getArkadeStorageAdapter();
  const contracts = await contractRepository.getContracts();
  const out = new Map<string, StoredExitCoin>();
  for (const contract of contracts) {
    if (contract.type !== ARKADE_CLIENT_RECOVERY_CONTRACT_TYPE) continue;
    if (isRecoveryOnly(contract) || !contract.address) continue;
    for (const vtxo of await walletRepository.getVtxos(contract.address)) {
      const outpoint = `${vtxo.txid}:${vtxo.vout}`;
      if (vtxo.script !== contract.script || out.has(outpoint)) continue;
      if (isVtxoSpent(vtxo) || (vtxo as { isUnrolled?: boolean }).isUnrolled) continue;
      out.set(outpoint, {
        outpoint,
        value: vtxo.value,
        pkScriptHex: String(contract.script),
        contractParams: contract.params,
      });
    }
  }
  return out;
}

export type OfflineExitContext = {
  wallet: Wallet;
  networkName: NetworkName;
  onchainProvider: OnchainProvider;
  /** Stored coins left out: no captured branch and the indexer could not give one. */
  unresolvedCoins: number;
};

const INDEXER_PROBE_TIMEOUT_MS = 8_000;

type ChainProbe = Pick<RestIndexerProvider, "getVtxoChain">;
type BranchLookup = { hasBranch(outpoint: { txid: string; vout: number }): Promise<boolean> };

async function readsChain(indexer: ChainProbe, vtxo: ExtendedVirtualCoin): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      indexer.getVtxoChain({ txid: vtxo.txid, vout: vtxo.vout }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("indexer probe timeout")),
          INDEXER_PROBE_TIMEOUT_MS,
        );
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The coins an exit can resolve: every coin with a captured branch, plus each
 * coin without one whose chain the indexer gives. After the first failed
 * indexer read the remaining uncovered coins are dropped without a request,
 * so one uncaptured coin never blocks the others with the indexer down.
 */
export async function resolvableExitVtxos(
  vtxos: ExtendedVirtualCoin[],
  branches: BranchLookup,
  indexer: ChainProbe,
): Promise<{ vtxos: ExtendedVirtualCoin[]; unresolved: number }> {
  const out: ExtendedVirtualCoin[] = [];
  let unresolved = 0;
  let indexerDown = false;
  for (const vtxo of vtxos) {
    let covered = false;
    try {
      covered = await branches.hasBranch({ txid: vtxo.txid, vout: vtxo.vout });
    } catch {}
    if (covered) {
      out.push(vtxo);
      continue;
    }
    if (!indexerDown && (await readsChain(indexer, vtxo))) {
      out.push(vtxo);
      continue;
    }
    indexerDown = true;
    unresolved++;
  }
  return { vtxos: out, unresolved };
}

/**
 * The wallet seen by `UnilateralExit`, built from this device alone and
 * signing only with `identity` (the client key, or a watch-only one).
 */
export async function buildOfflineExitWallet(identity: SingleKey): Promise<OfflineExitContext> {
  registerArkadeClientRecoveryContractHandler();
  const networkName = offlineExitNetworkName();
  const onchainProvider = await exitOnchainProvider(networkName);
  const { contractRepository } = getArkadeStorageAdapter();
  const capture = getArkadeExitCaptureStorage();
  // Last source only, for a branch this device does not hold.
  const indexerProvider = new RestIndexerProvider(arkadeServerConfigService.getArkadeNodeUrl());
  const { vtxos, unresolved } = await resolvableExitVtxos(
    await storedExitVtxos(),
    capture.virtualTxRepository,
    indexerProvider,
  );
  const wallet = {
    identity,
    network: getNetwork(networkName),
    onchainProvider,
    contractRepository,
    virtualTxRepository: capture.virtualTxRepository,
    exitDataCapture: capture.exitDataCapture,
    indexerProvider,
    getVtxos: async () => vtxos,
    signInputsByWitnessScript: (tx: Transaction) => identity.sign(tx),
  } as unknown as Wallet;
  return { wallet, networkName, onchainProvider, unresolvedCoins: unresolved };
}
