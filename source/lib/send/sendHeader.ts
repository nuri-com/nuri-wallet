// What an amount screen's top bar says about who is paid (operation.html
// boards 1, 6, 17-23): "Send to" over the name and the identifier, or over the
// identifier alone when the recipient is not in the address book. A Lightning
// invoice names itself instead of a person.

export type SendHeader = {
  /** "Send to", or "Lightning invoice" for an invoice. */
  title: "send-to" | "invoice";
  /** The contact's or Nuri user's name; absent for an unsaved address. */
  name: string | null;
  /** The handle, the shortened address or the payout's summary. */
  detail: string | null;
};

/**
 * A long address with the ellipsis in the middle, as the pages write them:
 * "bc1q…5mdq", "ark1q…3d9w" (the prefix up to its first character after the
 * "1"), an invoice or an 0x address with six in front ("lnbc47…k3pz").
 */
export function shortIdentifier(raw: string): string {
  const value = raw.trim();
  // A Lightning address or a phone number reads as typed.
  if (value.includes("@") || value.startsWith("+")) return value;
  if (value.length <= 13) return value;
  const lower = value.toLowerCase();
  const head =
    lower.startsWith("ln") || lower.startsWith("0x")
      ? value.slice(0, 6)
      : (/^[a-z]{2,5}1[a-z0-9]/i.exec(value)?.[0] ?? value.slice(0, 4));
  return `${head}…${value.slice(-4)}`;
}

/** How long an invoice has left: "9:41" under ten minutes, "58 min", "3 h"; null once it lapsed. */
export function invoiceTimeLeft(expiresAtSec: number, nowMs: number): string | null {
  const left = Math.floor(expiresAtSec - nowMs / 1000);
  if (!Number.isFinite(left) || left <= 0) return null;
  if (left < 600) return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  if (left < 7200) return `${Math.floor(left / 60)} min`;
  return `${Math.floor(left / 3600)} h`;
}

export function sendHeader(input: {
  person: { name: string; nuriUsername?: string } | null;
  /** The address or summary the send pays; ignored when a handle names it. */
  identifier: string | null;
  invoice?: boolean;
}): SendHeader {
  const { person, identifier, invoice = false } = input;
  if (invoice) return { title: "invoice", name: null, detail: identifier };
  if (person) {
    const handle = person.nuriUsername ? `@${person.nuriUsername}` : null;
    // A Nuri user known only by their username shows the handle once.
    if (handle && person.name === person.nuriUsername) {
      return { title: "send-to", name: null, detail: handle };
    }
    return {
      title: "send-to",
      name: person.name,
      detail: handle ?? (identifier ? shortIdentifier(identifier) : null),
    };
  }
  return {
    title: "send-to",
    name: null,
    detail: identifier ? shortIdentifier(identifier) : null,
  };
}
