// lib/wirex/inboundThirdParty.ts
// Which receiving rails Wirex explicitly restricts to the holder's own
// accounts. Payments may come from anyone by default, so a rail only counts as
// restricted when its third-party inbound capability is present with a status
// other than "Active". A missing capability, an empty list or an unreadable
// read is NOT a restriction and shows no notice.
// Docs: https://docs.wirexapp.com/docs/retail-capabilities

export interface InboundCapability {
  type?: string | null;
  status?: string | null;
  [key: string]: unknown;
}

/** true = third-party payments on that rail are explicitly not active. */
export interface OwnNameOnlyRails {
  sepa: boolean;
  uk: boolean;
}

export const NO_OWN_NAME_ONLY_RAILS: OwnNameOnlyRails = { sepa: false, uk: false };

function isRestricted(capabilities: readonly InboundCapability[], type: string): boolean {
  const capability = capabilities.find((c) => c?.type === type);
  const status = typeof capability?.status === "string" ? capability.status.trim() : "";
  return status !== "" && status !== "Active";
}

export function ownNameOnlyRails(
  capabilities: readonly InboundCapability[] | null | undefined,
): OwnNameOnlyRails {
  if (!Array.isArray(capabilities)) return NO_OWN_NAME_ONLY_RAILS;
  return {
    sepa: isRestricted(capabilities, "SepaIn3rdParty"),
    uk: isRestricted(capabilities, "FasterPaymentsIn3rdParty"),
  };
}

/** The i18n key of the sender notice for the rail shown, or null for none. */
export function ownNameOnlyNoticeKey(
  rail: string | null | undefined,
  rails: OwnNameOnlyRails | null | undefined,
): "screen.WirexCard.ownNameOnlySepa" | "screen.WirexCard.ownNameOnlyUk" | null {
  if (rail === "sepa" && rails?.sepa) return "screen.WirexCard.ownNameOnlySepa";
  if (rail === "uk" && rails?.uk) return "screen.WirexCard.ownNameOnlyUk";
  return null;
}
