// Keys a unilateral exit runs under (#1627). An exit never involves the Nuri
// server: it pays out through the client-only recovery leaf, signed by the
// user's own key, and funds its fees from a plain onchain wallet of that key.
// Shared by the Settings exit and the debug exit screen.
import {
  type NetworkName,
  OnchainWallet,
  SingleKey,
  type Transaction,
  type Wallet,
} from "@arkade-os/sdk";
import { hexToBytes } from "../../../lib/bytes";
import { zeroize } from "../../../lib/crypto";
import type { ArkadeRemoteIdentity } from "../ArkadeRemoteIdentity";
import { getOrCreateArkadeIdentity } from "./identity";
import { logArkadeWalletSignTrace } from "./logging";
import { truncateForLog } from "./utils";

export function xOnlyFromCompressedPk33(pk33: string): string {
  const normalized = String(pk33 || "")
    .trim()
    .toLowerCase();
  return /^[0-9a-f]{66}$/.test(normalized) ? normalized.slice(2) : "";
}

const NETWORK_NAMES: readonly NetworkName[] = [
  "bitcoin",
  "testnet",
  "signet",
  "mutinynet",
  "regtest",
];

function asNetworkName(value: unknown): NetworkName | null {
  const name = String(value || "").trim() as NetworkName;
  return NETWORK_NAMES.includes(name) ? name : null;
}

/**
 * The wallet's network name. The SDK wallet carries a `network` object, not a
 * name: its canonical `name` when the SDK resolved it, else the address
 * prefix. The tb-family shares one prefix, so without a name it stays unknown.
 */
export function walletNetworkName(wallet: Pick<Wallet, "network">): NetworkName {
  const network = (wallet as { network?: { name?: unknown; bech32?: unknown } })?.network;
  const named = asNetworkName(network?.name);
  if (named) return named;
  const bech32 = String(network?.bech32 || "").trim();
  if (bech32 === "bc") return "bitcoin";
  if (bech32 === "bcrt") return "regtest";
  throw new Error("arkade wallet network unavailable");
}

/** The user's own client key as a single-key identity. Opens the passkey. */
export async function getClientSingleKeyIdentity(): Promise<SingleKey> {
  const identity = await getOrCreateArkadeIdentity();
  const pubCtx = await identity.getSigningPublicContext();
  const priv = await identity.getSigningKeyCopy(pubCtx.clientPk33);
  try {
    logArkadeWalletSignTrace("client_exit_key_ready", {
      source: "passkey_prf",
      client_pk: truncateForLog(pubCtx.clientPk33, 18),
      expected_next: "build_client_only_exit_identity",
    });
    return SingleKey.fromPrivateKey(priv.slice());
  } finally {
    zeroize(priv);
    identity.clearClientSigningKey("client_exit_identity_created");
  }
}

/** The client key's public half, for reads that sign nothing. No prompt. */
export async function getClientXOnlyHex(wallet: Wallet): Promise<string> {
  const pubCtx = await (wallet.identity as ArkadeRemoteIdentity).getSigningPublicContext();
  const xonly = xOnlyFromCompressedPk33(pubCtx.clientPk33);
  if (!xonly) throw new Error("arkade client key unavailable");
  return xonly;
}

/** An identity that only knows the client public key: quotes, never signatures. */
export function watchOnlyClientIdentity(clientXOnlyHex: string): SingleKey {
  const xonly = hexToBytes(clientXOnlyHex);
  return {
    xOnlyPublicKey: async () => xonly,
    sign: async (_tx: Transaction): Promise<Transaction> => {
      throw new Error("watch-only exit identity cannot sign");
    },
  } as unknown as SingleKey;
}

/** The onchain wallet of the client key: it pays the exit's fees. */
export async function getExitFeeWallet(
  wallet: Wallet,
  identity: SingleKey,
): Promise<OnchainWallet> {
  return OnchainWallet.create(identity, walletNetworkName(wallet), wallet.onchainProvider);
}

/**
 * The Arkade wallet seen as the client key: the same coins, contracts, captured
 * exit branches and providers, but every signature comes from `identity`. The
 * wallet's own signer router would sign with the Nuri cosigner session instead,
 * which cannot sign the client-only leaf.
 */
export function asClientKeyWallet(wallet: Wallet, identity: SingleKey): Wallet {
  return Object.create(wallet, {
    identity: { value: identity },
    signInputsByWitnessScript: { value: (tx: Transaction) => identity.sign(tx) },
  }) as Wallet;
}
