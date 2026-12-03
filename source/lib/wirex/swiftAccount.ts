// The user's own SWIFT receiving account (#264). Wirex opens one for most
// verified users next to the euro IBAN; banking.nuri.com 0.50.0 returns it as
// the `type: "Swift"` row of /status bank_accounts[] with the holder name and
// the reference Wirex may require on incoming wires. A sender abroad needs the
// account number, the SWIFT/BIC code and, when set, that reference.

import { BIC_RE } from "../addressBook/contact";

type BankAccountLike = {
  type?: string | null;
  account_type?: string | null;
  status?: string | null;
  currency?: string | null;
  iban?: string | null;
  bic?: string | null;
  account_number?: string | null;
  mandatory_reference?: string | null;
  account_holder?: string | null;
};

export interface SwiftBankDetails {
  /** IBAN, or the plain account number where Wirex gives no IBAN. */
  accountNumber: string;
  /** SWIFT/BIC code of the receiving bank. */
  bic: string;
  /** Currency the account receives in (e.g. "USD"); null when not stated. */
  currency: string | null;
  /** Reference the sender must put on the wire; null when Wirex sets none. */
  reference: string | null;
  /**
   * Beneficiary name Wirex holds on this row; null when not stated. It can
   * differ from the KYC profile name, and a wire must carry this one.
   */
  accountHolder: string | null;
}

function text(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The SWIFT account a sender abroad can wire to: the Active `Swift` row that
 * has both an account number (IBAN or plain) and a SWIFT/BIC code. null while
 * there is none, it is not Active yet, or the server predates 0.50.0 and only
 * part of the row arrives — never a half set a wire would bounce on.
 */
export function swiftBankDetails(
  accounts: readonly BankAccountLike[] | null | undefined,
): SwiftBankDetails | null {
  for (const account of accounts ?? []) {
    const type = text(account?.type ?? account?.account_type).toLowerCase();
    if (type !== "swift") continue;
    if (text(account.status).toLowerCase() !== "active") continue;
    const accountNumber = (text(account.iban) || text(account.account_number)).replace(/\s/g, "");
    const bic = text(account.bic).replace(/\s/g, "").toUpperCase();
    if (!accountNumber || !BIC_RE.test(bic)) continue;
    return {
      accountNumber,
      bic,
      currency: text(account.currency).toUpperCase() || null,
      reference: text(account.mandatory_reference) || null,
      accountHolder: text(account.account_holder).replace(/\s+/g, " ") || null,
    };
  }
  return null;
}
