// lib/send/newRecipientKinds.ts
// The New recipient menu's order (#1874): the types picked most recently sit
// on top, the rest wait behind More. Someone who never picked one sees the
// default order. Showing every type at once stops working as types are added,
// so the menu adapts to what each person uses instead.

export type NewRecipientKind = "nuri" | "bank" | "bitcoin" | "card" | "mobile";

/** Every type, in the order a first-time user sees them. */
export const NEW_RECIPIENT_KINDS: readonly NewRecipientKind[] = [
  "nuri",
  "bank",
  "bitcoin",
  "card",
  "mobile",
];

/** How many types show before More. */
export const NEW_RECIPIENT_KINDS_SHOWN = 3;

const isKind = (value: string): value is NewRecipientKind =>
  (NEW_RECIPIENT_KINDS as readonly string[]).includes(value);

/**
 * `recent` = stored picks, newest first (unknown or repeated entries are
 * skipped). Top = the most recent picks, filled up in the default order;
 * more = every other type, in the default order.
 */
export function orderNewRecipientKinds(
  recent: readonly string[],
  shown = NEW_RECIPIENT_KINDS_SHOWN,
): { top: NewRecipientKind[]; more: NewRecipientKind[] } {
  const picked = [...new Set(recent.filter(isKind))];
  const ordered = [...picked, ...NEW_RECIPIENT_KINDS.filter((kind) => !picked.includes(kind))];
  const top = ordered.slice(0, shown);
  const more = NEW_RECIPIENT_KINDS.filter((kind) => !top.includes(kind));
  return { top, more };
}
