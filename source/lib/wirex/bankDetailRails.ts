// lib/wirex/bankDetailRails.ts
// Which receiving details the Bank tab can offer, one group per rail, so IBAN/BIC,
// UK sort code/account number and the SWIFT account are never read as one list.
// Pure, so the grouping is tested without a renderer.
import type { SwiftBankDetails } from "./swiftAccount";

/** sepa = EUR IBAN/BIC, uk = GBP sort code/account number (Faster Payments), swift = wires from abroad. */
export type BankDetailRail = "sepa" | "uk" | "swift";

type BankDetailsInput = {
  iban?: string | null;
  sortCode?: string | null;
  accountNumber?: string | null;
  swiftBank?: SwiftBankDetails | null;
};

/** Only the rails whose details exist, in a fixed order (EUR first). */
export function bankDetailRails(details: BankDetailsInput): BankDetailRail[] {
  const rails: BankDetailRail[] = [];
  if (details.iban) rails.push("sepa");
  if (details.sortCode && details.accountNumber) rails.push("uk");
  if (details.swiftBank) rails.push("swift");
  return rails;
}

/** The picked rail while it is still offered, else the first one; null when there is none. */
export function activeBankDetailRail(
  rails: readonly BankDetailRail[],
  picked: BankDetailRail | null,
): BankDetailRail | null {
  return picked && rails.includes(picked) ? picked : (rails[0] ?? null);
}
