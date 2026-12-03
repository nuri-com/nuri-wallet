// lib/send/recipientRows.ts
// The people on the recipient step: one row per way a contact can be paid.
// A person paid through the send flow is ONE row (the flow picks the balance
// and the address); a saved bank account or card is its own row, because it is
// paid from Visa & Banking by another flow. Pure: no I/O, no React Native.
import {
  type Contact,
  contactMatches,
  type Destination,
  payableContacts,
} from "../addressBook/contact";
import { shortIdentifier } from "./sendHeader";

/** What a row pays, shown as the small mark on its avatar. */
export type RecipientRowKind = "nuri" | "bitcoin" | "lightning" | "wallet" | "bank" | "card";

export type RecipientRow = {
  /** Per contact and account, opaque (a random contact id and an index): the recent list stores it. */
  key: string;
  contact: Contact;
  /** The destination the row shows (for a Nuri user, one of their addresses). */
  destination: Destination;
  /** Set for a Nuri user: they are paid at what their username has now. */
  username?: string;
  kind: RecipientRowKind;
  /** Which flow pays it: the send flow, or Visa & Banking. */
  pays: "send" | "bank" | "card";
};

/**
 * A row's second line (send.html): the handle for a Nuri user, otherwise the
 * account in a few characters: "N26 ···4521", "Visa ···7712", "bc1q…9m7t",
 * a Lightning address whole.
 */
export function recipientRowDetail(row: Pick<RecipientRow, "destination" | "username">): string {
  if (row.username) return `@${row.username}`;
  const d = row.destination;
  switch (d.type) {
    case "bank":
      return `${d.label?.trim() || "IBAN"} \u00b7\u00b7\u00b7${d.iban.replace(/\s+/g, "").slice(-4)}`;
    case "card": {
      const brand = d.number.startsWith("4")
        ? "Visa"
        : /^(5[1-5]|2[2-7])/.test(d.number)
          ? "Mastercard"
          : d.label?.trim() || "Card";
      return `${brand} \u00b7\u00b7\u00b7${d.number.slice(-4)}`;
    }
    case "phone":
      return d.e164;
    case "email":
      return d.email;
    default:
      return shortIdentifier(d.raw);
  }
}

/** The mark a row's avatar carries for its kind. */
export function recipientRowKind(destination: Destination, username?: string): RecipientRowKind {
  if (username) return "nuri";
  switch (destination.type) {
    case "bank":
      return "bank";
    case "card":
      return "card";
    case "lightning":
      return "lightning";
    case "crypto":
      return destination.network === "bitcoin" || destination.network === "ark"
        ? "bitcoin"
        : "wallet";
    default:
      return "wallet";
  }
}

/**
 * Every row the recipient step can offer, alphabetical, a person's rows
 * together. `sendable` is the send flow's own test (a balance can pay it);
 * bank and card rows only while the Visa & Banking account can pay out.
 */
export function recipientRows(
  contacts: Contact[],
  sendable: (destination: Destination) => boolean,
  bankReady: boolean,
): RecipientRow[] {
  const send = new Map(
    payableContacts(contacts, sendable, () => 0, true).map((s) => [s.contact.id, s]),
  );
  const rows: RecipientRow[] = [];
  const live = contacts.filter((c) => !c.deleted).sort((a, b) => a.label.localeCompare(b.label));
  for (const contact of live) {
    const pick = send.get(contact.id);
    if (pick) {
      rows.push({
        key: `${contact.id}:send`,
        contact,
        destination: pick.destination,
        ...(pick.username ? { username: pick.username } : {}),
        kind: recipientRowKind(pick.destination, pick.username),
        pays: "send",
      });
    }
    if (!bankReady) continue;
    // Keys name the destination by its place in the contact, never by its
    // value: they are stored in plain app storage for the recent list, and an
    // IBAN or card number has no business there.
    for (const [index, destination] of contact.destinations.entries()) {
      if (destination.type === "bank") {
        rows.push({
          key: `${contact.id}:bank:${index}`,
          contact,
          destination,
          kind: "bank",
          pays: "bank",
        });
      } else if (destination.type === "card") {
        rows.push({
          key: `${contact.id}:card:${index}`,
          contact,
          destination,
          kind: "card",
          pays: "card",
        });
      }
    }
  }
  return rows;
}

/** How many rows the step shows before "All contacts". */
export const RECENT_RECIPIENTS = 4;

/**
 * The rows the step shows up front: the ones picked most recently, newest
 * first, then the rest in list order until `count` are shown.
 */
export function recentRecipientRows(
  rows: RecipientRow[],
  recentKeys: readonly string[],
  count = RECENT_RECIPIENTS,
): RecipientRow[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const out: RecipientRow[] = [];
  for (const key of recentKeys) {
    const row = byKey.get(key);
    if (row && !out.includes(row)) out.push(row);
    if (out.length >= count) return out;
  }
  for (const row of rows) {
    if (out.length >= count) break;
    if (!out.includes(row)) out.push(row);
  }
  return out;
}

/** Rows matching what is typed in search: name, note, username or any address. */
export function searchRecipientRows(rows: RecipientRow[], query: string): RecipientRow[] {
  if (!query.trim()) return rows;
  return rows.filter((row) => contactMatches(row.contact, query));
}

/** How many recent picks are kept. */
export const RECENT_RECIPIENTS_KEPT = 10;

/** The recent list after picking `key`: it moves to the front. */
export function rememberRecentRecipient(
  keys: readonly string[],
  key: string,
  max = RECENT_RECIPIENTS_KEPT,
): string[] {
  return [key, ...keys.filter((k) => k !== key)].slice(0, max);
}
