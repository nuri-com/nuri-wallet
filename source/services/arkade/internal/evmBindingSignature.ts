// The EVM address proof, sent with the address (#183).
//
// The Arkade server stores a new evm_address (and a Safe owner EOA) only with
// that address's signature of "nuri-evm-binding-v1:<credIdB64u>"
// (lib/arkade/evmAddressProof.ts), so a script cannot claim someone else's
// wallet. Never a new prompt: the key is used only if it is already unlocked;
// otherwise the caller leaves the address out and a later sync sends it.

import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, zeroize } from "../../../lib/crypto";
import { evmBindingMessage } from "../../../lib/arkade/evmAddressProof";
import { peekUnlockedPrivateKey } from "../../../lib/secureKeyStorage";

/** The credential id the server's auth token carries, or null before sign-in. */
export function receiveOwnerCredId(identity: { getReceiveOwner(): { credIdB64u: string } }):
  | string
  | null {
  try {
    return identity.getReceiveOwner().credIdB64u || null;
  } catch {
    return null;
  }
}

/**
 * personal_sign of the binding message by `address`, or null when the EVM key
 * is locked, missing, or is not that address (a signature by another key
 * would make the server refuse the whole request).
 */
export async function signEvmBindingIfUnlocked(
  address: string | null | undefined,
  credIdB64u: string | null | undefined,
): Promise<string | null> {
  if (!address || !credIdB64u) return null;
  let keyBytes: Uint8Array | null = null;
  try {
    keyBytes = peekUnlockedPrivateKey("ethereum");
    if (!keyBytes) return null;
    const account = privateKeyToAccount(`0x${bytesToHex(keyBytes)}` as `0x${string}`);
    if (account.address.toLowerCase() !== address.toLowerCase()) return null;
    return await account.signMessage({ message: evmBindingMessage(credIdB64u) });
  } catch {
    return null;
  } finally {
    if (keyBytes) zeroize(keyBytes);
  }
}
