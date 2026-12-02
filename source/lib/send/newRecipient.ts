// lib/send/newRecipient.ts
// The "Bitcoin wallet" form of the recipient step: what a typed, pasted or
// scanned string is, whether it can be given a name, and the contact a named
// recipient becomes once the send went out. Pure.
import {
  type Contact,
  type ContactInput,
  type Destination,
  normalizeDestination,
} from "../addressBook/contact";
import { recipientContactWrite, type RecipientContactWrite } from "../addressBook/savedRecipient";
import type { RecipientInput } from "./recipientInput";
import type { SendRecipient } from "./sendRouting";

/** What the Bitcoin wallet form recognised, or null when it is not a Bitcoin recipient. */
export type BitcoinFormKind = "bitcoin" | "ark" | "lightning-address" | "invoice";

const INVOICE_RE = /^ln(bc|tb|tbs|bcrt)[0-9]/i;
const LNURL_RE = /^lnurl/i;

/** The kind a parsed input has on the Bitcoin wallet form. */
export function bitcoinFormKind(input: RecipientInput | null): BitcoinFormKind | null {
  if (!input || input.kind !== "destinations" || input.destinations.length !== 1) return null;
  const [destination] = input.destinations;
  if (destination.type === "crypto") {
    if (destination.network === "bitcoin") return "bitcoin";
    if (destination.network === "ark") return "ark";
    return null;
  }
  if (destination.type !== "lightning") return null;
  const raw = destination.raw.trim();
  if (INVOICE_RE.test(raw)) return "invoice";
  // A phone number abroad also pays over Lightning, but it is not a wallet.
  if (raw.includes("@") || LNURL_RE.test(raw)) return "lightning-address";
  return null;
}

/** An invoice is paid once: it never takes a name. */
export const takesName = (kind: BitcoinFormKind | null): boolean =>
  kind !== null && kind !== "invoice";

/**
 * A scanned recipient the Bitcoin wallet form should open on, so the user can
 * name it: one plain Bitcoin, Ark or Lightning address that is no one's yet
 * and asks for no amount. Anything else (a contact, an invoice, a payment
 * request, an account abroad, a wallet address) goes straight to the amount.
 */
export function nameableScan(recipient: SendRecipient): string | null {
  if (recipient.person || recipient.payout) return null;
  if (recipient.amountSats || recipient.amountStable) return null;
  const kind = bitcoinFormKind({ kind: "destinations", destinations: recipient.destinations });
  return takesName(kind) ? recipient.destinations[0].raw : null;
}

/** The recipient the form hands on: named on screen, saved later if the user keeps the switch on. */
export function namedRecipient(recipient: SendRecipient, name: string): SendRecipient {
  const saveName = name.trim().replace(/\s+/g, " ");
  if (!saveName) return recipient;
  return {
    ...recipient,
    saveName,
    person: recipient.person ? { ...recipient.person, name: saveName } : { name: saveName },
  };
}

/**
 * The address book write for a recipient the user named, once the send went
 * out; null when there is nothing to save (no name, or already saved). A Nuri
 * user becomes a contact with their username, so later sends find them by it.
 */
export function sentRecipientWrite(
  contacts: Contact[],
  recipient: SendRecipient,
): RecipientContactWrite {
  const name = recipient.saveName?.trim();
  if (!name) return null;
  const username = recipient.person?.nuriUsername?.trim().toLowerCase();
  if (username) {
    if (contacts.some((c) => !c.deleted && c.nuriUsername?.toLowerCase() === username)) {
      return null;
    }
    const destinations: Destination[] = [];
    for (const destination of recipient.destinations) {
      try {
        destinations.push(normalizeDestination(destination));
      } catch {}
    }
    // A contact needs at least one address; the username lookup always gives one.
    if (destinations.length === 0) return null;
    const input: ContactInput = { label: name, nuriUsername: username, destinations };
    return { input };
  }
  const [destination] = recipient.destinations;
  return destination ? recipientContactWrite(contacts, name, destination) : null;
}
