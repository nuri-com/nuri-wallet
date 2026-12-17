// lib/send/evmRecipientCheck.ts
// Who is paid at a plain `0x...` (#1783, #2173). A plain `0x...` (network
// "evm") names no network: when it belongs to a Nuri user, asked now, it is
// paid as that user; anyone else's is paid on Base, and the amount screens warn
// that the address must take Base. Pure: the lookups are injected.
import type { Destination } from "../addressBook/contact";
import { shortAddress } from "../formatting";
import type { SendRecipient } from "./sendRouting";

/**
 * The send sheet's note when a Nuri user is paid at another address than the
 * one scanned or saved for them (#1897), or null when there is nothing to say.
 * Compared against the address actually paid, case-insensitively, so it holds
 * whichever rail picked that address.
 */
export function paidAddressNote(
  replacedAddress: string | null | undefined,
  paidAddress: string,
): { scanned: string; paid: string } | null {
  const scanned = replacedAddress?.trim() ?? "";
  const paid = paidAddress.trim();
  if (!scanned || !paid || scanned.toLowerCase() === paid.toLowerCase()) return null;
  return { scanned: shortAddress(scanned), paid: shortAddress(paid) };
}

/**
 * Whether the send pays the plain 0x... that was taken to be on Base (#2173),
 * so its amount screen warns. Compared case-insensitively against the address
 * actually paid, so it holds whichever rail picked that address.
 */
export function paysAssumedBase(
  assumedBase: string | null | undefined,
  paidAddress: string,
): boolean {
  const assumed = assumedBase?.trim().toLowerCase() ?? "";
  return assumed !== "" && assumed === paidAddress.trim().toLowerCase();
}

/** An EVM address with no network named. */
export const isUnnamedEvm = (destination: Destination): boolean =>
  destination.type === "crypto" && destination.network === "evm";

export type EvmRecipientLookup = {
  /** Lowercase address -> username, or null for nobody. Throws when it cannot ask. */
  usernames: (addresses: string[]) => Promise<Record<string, string | null>>;
  /** The Nuri user as a recipient, at the addresses their username has now;
   * null when the username pays nowhere. */
  nuriUser: (username: string) => Promise<SendRecipient | null>;
};

/**
 * The recipient to pay. A recipient just looked up by username is already
 * current and need not come through here.
 */
export async function checkEvmRecipient(
  recipient: SendRecipient,
  lookup: EvmRecipientLookup,
): Promise<SendRecipient> {
  const unnamed = recipient.destinations.filter(isUnnamedEvm);
  if (unnamed.length === 0) return recipient;

  // A Nuri user is paid at the addresses their username has now, never at an
  // address saved or typed for them, which may be retired (#1770).
  const known = recipient.person?.nuriUsername?.toLowerCase();
  const key = (destination: Destination) => destination.raw.trim().toLowerCase();
  const usernames = known
    ? [known]
    : await lookup
        .usernames([...new Set(unnamed.map(key))])
        .then((names) => unnamed.map((destination) => names[key(destination)]));
  for (const username of usernames) {
    if (!username) continue;
    const user = await lookup.nuriUser(username);
    if (!user) continue;
    // Made visible, not refused (#1897): an old address still pays the user's
    // current one, but the send sheet names the address it replaced.
    const current = new Set(user.destinations.map(key));
    const replaced = unnamed.some((destination) => current.has(key(destination)))
      ? null
      : unnamed[0].raw.trim();
    return {
      ...user,
      ...(recipient.amountSats ? { amountSats: recipient.amountSats } : {}),
      ...(recipient.amountStable ? { amountStable: recipient.amountStable } : {}),
      ...(replaced ? { replacedAddress: replaced } : {}),
    };
  }
  // Nobody's: paid on Base (#2173), the address unchanged. The amount screens
  // warn that it must take Base. Every other address stays as it was.
  return {
    ...recipient,
    destinations: recipient.destinations.map((destination) =>
      destination.type === "crypto" && isUnnamedEvm(destination)
        ? { ...destination, network: "base" }
        : destination,
    ),
    assumedBase: unnamed[0].raw.trim(),
  };
}
