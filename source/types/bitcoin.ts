import type { SaveContactOffer } from "../lib/send/sendSaveSlot";
import type { SendSuccessReport } from "../lib/send/sendSuccessReport";
import type { SendBalanceOption } from "../components/send/SendFromRow";
import type { SendBalance } from "../lib/send/sendRouting";
import type { LightningTopUpSource } from "../lib/send/lightningTopUp";
// Centralized types for bitcoin domain — extracted from screen files

export type BitcoinTransactionsProps = {
  visible: boolean;
  onClose: () => void;
  address?: string;
  /**
   * Every address whose on-chain rows belong to this rail. A row is classified
   * against the address it was read for, so this list is what decides rail
   * membership and cannot be collapsed into `address`. History only: `address`
   * stays the single address the rail fetches, caches and is paid at.
   * Omitted = the rail is exactly `address`.
   */
  historyAddresses?: readonly string[];
  /**
   * Which bitcoin rail's activity this is. The two rails are separate accounts —
   * the arkade wallet and the MuSig2 on-chain one — and the fetch returns both,
   * so without this each rail's list showed the other's transactions as well.
   * "bitcoin" is the one history the Bitcoin screen opens: both rails in one
   * timeline, each transaction once. Omitted = both as well, without the merge.
   */
  rail?: "arkade" | "onchain" | "bitcoin";
};

export type TxInput = {
  txid?: string;
  vout?: number;
  prevout?: {
    scriptpubkey?: string;
    scriptpubkey_address?: string;
    value?: number;
  } | null;
};

export type TxOutput = {
  scriptpubkey: string;
  scriptpubkey_address?: string;
  value?: number;
};

export type AddressTx = {
  txid: string;
  fee?: number;
  status?: {
    confirmed: boolean;
    block_time?: number;
    block_height?: number;
    block_hash?: string;
  };
  vin?: TxInput[];
  vout: TxOutput[];
};

export type BitcoinSendProps = {
  visible: boolean;
  presetAddress?: string;
  presetAmountSats?: string;
  allowAmountEdit?: boolean;
  /** Which wallet the sats leave from, chosen in BitcoinSendSourceModal. */
  sendSource?: "arkade" | "onchain";
  onClose: () => void;
  /** Back to the recipient step (the step before); absent = the screen keeps its Close. */
  onBack?: () => void;
  /** `saveToken`: the "Save as contact" attempt the send was confirmed with (SaveContactOffer). */
  /**
   * `afterClose`: the screen already closed (a Lightning send closes once it
   * is submitted) and this only reports the success, for saving the recipient;
   * the host must not touch the screens open now.
   */
  onSendSuccess?: (payload: SendSuccessReport) => void;
  /** The recipient as a person (contact, Nuri user): shown by name, not address. */
  person?: { name: string; nuriUsername?: string } | null;
  /** Every balance that can pay this recipient, for the "From" picker. */
  balanceOptions?: SendBalanceOption[];
  /** Another balance picked: the host opens the screen that pays from it. */
  onPickBalance?: (key: SendBalance) => void;
  /** A recipient the user named on the way in: saved as a contact once this send went out. */
  saveContact?: SaveContactOffer | null;
  /** A scanned invoice that states its amount: only the review shows, over the scanner (operation.html 9). */
  reviewOverScanner?: boolean;
  /** That review was closed: back to the camera. */
  onReviewDismiss?: () => void;
  /** The amount screen came up after all (something the review cannot say): the scanner can go. */
  onLeaveScanner?: () => void;
  /**
   * The other balances that can move sats to Bitcoin Lightning, each with the
   * most it can move, in the order to offer them. A fixed invoice larger than
   * the Lightning maximum then offers to move the difference (#1709).
   */
  lightningTopUpSources?: LightningTopUpSource[];
  /** Opens the Move to Bitcoin Lightning from that balance, for that many sats. The invoice stays open. */
  onMoveToLightning?: (from: LightningTopUpSource["key"], sats: number) => void;
};
