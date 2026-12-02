// @screen bitcoin.send
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform } from "react-native";
import * as Clipboard from "expo-clipboard";

import {
  Button,
  ButtonIcon,
  ButtonText,
  Header,
  IconButton,
  Scroll,
  Text,
  TextField,
  TextFieldButton,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import type { TextFieldHandle } from "@ds";

import AddressBookSuggestions, {
  useAddressBookContacts,
} from "../../../components/AddressBookSuggestions";
import { type Destination, savedContactFor } from "../../../lib/addressBook/contact";
import SendToTopbar from "../../../components/send/SendToTopbar";
import SendReviewSheet from "../../../components/send/SendReviewSheet";
import { formatFiat } from "../../../lib/currency/displayFiat";
import { type ReviewInput, satsFigure } from "../../../lib/send/reviewRows";
import { invoiceTimeLeft, sendHeader, shortIdentifier } from "../../../lib/send/sendHeader";
import SendAmountHero from "../../../components/send/SendAmountHero";
import { closedSendSuccess, openSendSuccess } from "../../../lib/send/sendSuccessReport";
import SendFromRow from "../../../components/send/SendFromRow";
import AmountKeypad from "../../../components/AmountKeypad";
import { BTC_LOGO, SATS_UNIT, bitcoinSecondaryAmount } from "../../../components/AmountDisplay";
import { useKeypadFit } from "../../../lib/useKeypadFit";
import { acceptsBitcoinSend, bitcoinSendCost } from "../../addressBook/addressBookModel";
import DsSheetHost from "../../../components/DsSheetHost";
import { btcSpotPriceService } from "../../../services/pricing/BtcSpotPriceService";
import { log } from "../../../services/logging/LoggerService";
import {
  ARKADE_BITCOIN_ONCHAIN_MIN_SEND_SATS,
  BITCOIN_LNURL_MIN_SEND_SATS,
} from "../../../config/constants";
import { useArkadeLightningLimits } from "../../../services/arkade/lightningLimits";
import { EventBus } from "../../../services/events/AppEventBusService";
import { PendingBitcoinSendsStore } from "../../../services/bitcoin/PendingBitcoinSendsStore";
import {
  bitcoinBalanceStore,
  OUTGOING_ARKADE_SEND_HOLD_TTL_MS,
} from "../../../services/bitcoin/BitcoinBalanceStore";
import { isArkAddress, isValidBitcoinAddressMainnet } from "../../../lib/bitcoin/address";
import { parseBitcoinUri } from "../../../lib/bitcoin/uri";
import { sendBitcoin, type BitcoinSendTarget } from "../../../services/bitcoin/BitcoinSendService";
import {
  assertDirectArkadeSendCanStart,
  isDirectArkadeSendReconciliationRequiredError,
  sendDirectArkadeWithReconciliation,
} from "../../../services/bitcoin/DirectArkadeSendReconciliationService";
import {
  estimateOnchainSendFeeSats,
  sendBitcoinOnchainFromMusig2,
} from "../../../services/bitcoin/OnchainSendService";
import { errMsg as errMsgText } from "../../../lib/errorMessage";
import type {
  ArkadeLightningSendAuthenticatedPayload,
  ArkadeLightningSendSubmittedPayload,
} from "../../../services/arkade/ArkadeLightningSendService";
import {
  isArkadeLightningLockupMismatchError,
  prefetchArkadeLightningQuote,
} from "../../../services/arkade/ArkadeLightningSendService";
import {
  clearPrefetchedArkadeIntentsLightningQuote,
  isArkadeLightningPaymentInProgressError,
  isLightningPaymentAlreadyStartedError,
} from "../../../services/swapkit/SwapKitArkadeLightningSendService";
import { reportErrorToSupport } from "../../../lib/support/reportErrorToSupport";
import { isUserCancelledAuth } from "../../../lib/support/isUserCancelledAuth";
import { isArkadeMaxSendAmountError } from "../../../services/arkade/internal/maxSendAmount";
import { isArkadeVtxoTooFreshError } from "../../../services/arkade/internal/settlementExpiryGap";
import { getArkadeWalletSummary } from "../../../services/arkade/ArkadeWalletService";
import {
  getArkadeArkSendMinimumSats,
  readSendChangeCoins,
  getArkadeOnchainSendMinimumSats,
} from "../../../services/arkade/ArkadeSendService";
import { planSendChangeSplit } from "../../../services/arkade/internal/sendChangeSplit";
import {
  arkadeSendableSats as sendableFromArkadeBalance,
  isBelowVtxoMinimum,
} from "../../../services/arkade/internal/sendMinimums";
import { t } from "../../../lib/i18n";
import { maxAmountForSpend } from "../../../lib/bitcoin/maxAmountForSpend";
import { type SendSpendRoute, maxSendableSats, sendSpendSats } from "../../../lib/send/sendSpend";
import { useArkadeExitCost } from "../../../services/arkade/arkadeExitCost";
import {
  exitMaxSats,
  exitSpendSats,
  isArkadeExitRepricedError,
} from "../../../services/arkade/internal/exitCost";
import { useCurrencyToggle, useKeypadEntry } from "../../../lib/useCurrencyToggle";
import { useLiveBtcPrice } from "../../../lib/bitcoin/useLiveBtcPrice";
import { satsFromAmountEntry } from "../../../lib/bitcoin/convert";
import { sanitizeDigits, sanitizeFiatDigits } from "../../../lib/sanitizeDigits";
import { useHomeCurrency } from "../../../lib/currency/useHomeCurrency";
import { decodeBolt11Facts, isBolt11Invoice } from "../../../lib/bitcoin/lightning";
import { useLightningToBitcoinMinSats } from "../../home/hooks/useLightningToBitcoinMinSats";
import {
  checkRemitInvoice,
  type RemitInvoiceRefusal,
  remitPressOutcome,
} from "../../../lib/remit/remitInvoiceGuard";
import { normalizeTanzanianMobileNumber } from "../../../lib/remit/tanzaniaPhone";
import { kenyaMpesaDestination, normalizeKenyanMobileNumber } from "../../../lib/remit/kenyaPhone";
import PayoutAbroadSheet from "../../../components/PayoutAbroadSheet";
import {
  createTzOrder,
  createZapRemitLightningInvoice,
  getZapRemitTerms,
  localToSats,
  quoteTzPayout,
  remitPayByPassed,
  remitPayWindowTooShort,
  tzPayBy,
  tzPaymentLapsed,
  type ZapRemitTerms,
} from "../../../services/remit/RemitService";
import { ownRemitRefundTargets } from "../../../services/remit/remitRefundTargets";
import {
  btcRailRefundAddress,
  executeV2BtcToStable,
  quoteV2BtcToStable,
} from "../../../services/swapkit/SwapKitV2BtcToStableService";
import {
  paysBySwap,
  TZ_METHODS,
  TZ_MOBILE,
  tzMobileDestination,
  type ZapRemitDestination,
} from "../../../lib/remit/zapremitForm";
import { resolveLightningBounds } from "../../../lib/bitcoin/lightningLimits";
import { maxFundAmountSats } from "../../../services/swapkit/SwapKitArkadeIntentsCreate";
import { paymentTimingStart } from "../../../lib/paymentTiming";
import {
  ArkadeToBtcExactOutputError,
  clearPrefetchedArkadeToBitcoinQuote,
  prefetchArkadeToBitcoinQuote,
  sendArkadeToBitcoinViaLightning,
} from "../../../services/swapkit/SwapKitV2ArkadeToBtcService";
import { SwapKitV2Error } from "../../../services/swapkit/SwapKitV2Service";
import { whenV2MovePaid } from "../../../services/swapkit/SwapKitV2MoveStatus";
import { type ReviewConsent, isReviewConsentExpired } from "../../../services/auth/reviewConsent";
import { usePreparedReview } from "../../../components/send/usePreparedReview";

/** The longest a review over the scanner waits for the invoice's price before it shows without it. */
const PRICE_WAIT_CAP_MS = 4000;
/** The longest a review waits on the wallet's payment before it lets go. */
const PAID_WAIT_CAP_MS = 180_000;
/** The order's wallet part is out and reported, or the cap passed (its pill carries it). */
const whenPaidOrCap = (orderId: string) =>
  Promise.race([
    whenV2MovePaid(orderId),
    new Promise<void>((resolve) => setTimeout(resolve, PAID_WAIT_CAP_MS)),
  ]);
import { type MovePill, startMovePill } from "../../../services/wallet/CardTransferPill";
import { getEthereumAddress } from "../../../lib/secureKeyStorage";
import {
  isLnurlNotPaymentLinkError,
  isLnurlPaymentInput,
  normalizeLightningInput,
  requestLnurlInvoice,
  resolveLnurlPayRequest,
} from "../../../services/bitcoin/LnurlService";
import { isNuriLightningAddress, toNuriUsername } from "../../../lib/pay/nuriUsername";
import { resolvePayRecipient } from "../../../lib/pay/resolvePayRecipient";
import { nuriUsernameDestination } from "../../../lib/pay/nuriUsernameDestination";
import { bitcoinDestination } from "../../../lib/addressBook/nuriContacts";
import { rememberNuriPayment } from "../../../services/addressBook/nuriContactSync";
import { createRecipientLookupGate } from "../../../lib/pay/recipientLookupGate";
import type { BitcoinSendProps } from "../../../types/bitcoin";
import { groupCount } from "../../../lib/formatting";
import AppFooter from "../../../components/AppFooter";

type Props = BitcoinSendProps;

// A saved Bitcoin destination the recipient field would accept: the contacts
// list never offers one that leaves Next disabled.
function acceptsPayableBitcoin(destination: Destination): boolean {
  if (!acceptsBitcoinSend(destination)) return false;
  const raw = destination.raw.trim();
  return isValidBitcoinAddressMainnet(raw) || isArkAddress(raw) || isLnurlPaymentInput(raw);
}

// `availableAtMs` is 0 when the wait could not be derived from the wallet's
// VTXO expiries — then the copy stays vague rather than naming a wrong time.
function formatOnchainTooFreshMessage(availableAtMs: number): string {
  const remainingMs = Number.isFinite(availableAtMs) ? availableAtMs - Date.now() : 0;
  if (remainingMs <= 0) return t("screen.BitcoinSendScreen.errorOnchainTooFresh");
  const remainingMinutes = Math.ceil(remainingMs / 60_000);
  if (remainingMinutes < 60) {
    return t("screen.BitcoinSendScreen.errorOnchainTooFreshMinutes", {
      minutes: String(remainingMinutes),
    });
  }
  return t("screen.BitcoinSendScreen.errorOnchainTooFreshHours", {
    hours: String(Math.ceil(remainingMs / 3_600_000)),
  });
}

export default function BitcoinSendScreen({
  visible,
  presetAddress,
  presetPayout,
  presetAmountSats,
  allowAmountEdit = true,
  sendSource = "arkade",
  onClose,
  onBack,
  onSendSuccess,
  person,
  balanceOptions,
  onPickBalance,
  saveContact,
  reviewOverScanner = false,
  onReviewDismiss,
  onLeaveScanner,
}: Props) {
  // The solver's live limits (lightningLimits.ts); a re-render follows a change.
  const lightningSendLimits = useArkadeLightningLimits(visible).send;
  // Above that ceiling an Arkade payment to a Bitcoin address leaves by a
  // collaborative exit; what it costs, from the operator's live fees.
  // Bumped when an exit is refused as repriced, so the review shows the new cost.
  const [exitCostKey, setExitCostKey] = useState(0);
  const exitCost = useArkadeExitCost(visible, exitCostKey);
  // The corridor's floor, read live: it follows the BTC price.
  const corridorMinSats = useLightningToBitcoinMinSats(visible);
  type InputMode = "sats" | "fiat";
  const [toAddress, setToAddress] = useState(presetAddress ?? "");
  // A short screen compacts the keypad before it scrolls.
  const keypadFit = useKeypadFit();
  const [busy, setBusy] = useState(false);
  // The review sheet over the amount step.
  const [reviewOpen, setReviewOpen] = useState(false);
  // A Lightning address is priced when Review is tapped: its invoice for the
  // typed amount is fetched, so the review states what leaves and what they
  // get, and Send pays that same invoice.
  const [addressQuote, setAddressQuote] = useState<{
    recipient: string;
    sats: number;
    invoice: string;
    paySats: number;
    receiveSats: number;
  } | null>(null);
  const addressQuoteRef = useRef(addressQuote);
  addressQuoteRef.current = addressQuote;
  const [pricing, setPricing] = useState(false);
  const pricingRunRef = useRef(0);
  // Opened over the scanner for an invoice that states its amount
  // (operation.html 9): only the review shows. What the review cannot say (not
  // enough balance, an invoice that cannot be paid, a failed send) brings the
  // amount screen up instead, and it stays.
  const [pageUp, setPageUp] = useState(false);
  useEffect(() => {
    if (visible) return;
    setReviewOpen(false);
    setPageUp(false);
    setPricing(false);
    setAddressQuote(null);
    pricingRunRef.current += 1;
  }, [visible]);
  // Confirming hands the send to the status pill, exactly like a move from the
  // Move sheet: the sheet steps away at once, the pill says "Preparing" (keep
  // the app open) until the wallet has signed, and the passkey prompt appears
  // when it is needed. The form is kept, not reset: a send refused before any
  // money moved brings the sheet back with its figures and the reason.
  const movePillRef = useRef<MovePill | null>(null);
  // The review stays up with its pending button until the wallet has signed
  // (each path closes the screen then), so the pill starts in processing and
  // never asks to keep the app open.
  const handOffToPill = useCallback(() => {
    movePillRef.current?.drop();
    movePillRef.current = startMovePill("processing");
  }, []);
  const takeBackFromPill = useCallback(() => {
    movePillRef.current?.drop();
    movePillRef.current = null;
  }, []);
  // Preview UI removed; build and approve happen in one step now
  const [fiatPerBtc, setFiatPerBtc] = useState<number | null>(null);
  const fiatCode = useHomeCurrency();
  const [balanceSats, setBalanceSats] = useState<number | null>(null);
  // What an OFFBOARD may move. Everything spendable can go over Lightning or to
  // an ark address; only a VTXO the server will accept as a settlement input can
  // leave on-chain, and a freshly settled one cannot for about a day.
  const [settleableSats, setSettleableSats] = useState<number | null>(null);
  // What the MuSig2 rail's own transaction will cost in miner fee, read from the
  // builder's fee model when the sheet opens. Zero until it answers, and unused
  // on the arkade corridor.
  const [onchainSendFeeSats, setOnchainSendFeeSats] = useState(0);
  // The server's own offboard floor, read live: it moved from 3000 to 330 sats
  // without a release, and a hardcoded figure here refuses sends the server
  // would accept.
  const [onchainMinSats, setOnchainMinSats] = useState(ARKADE_BITCOIN_ONCHAIN_MIN_SEND_SATS);
  // The node's floor for an ark-to-ark send (a new VTXO), read live. Null until
  // the node answers; the send re-reads it and refuses on its own.
  const [arkMinSats, setArkMinSats] = useState<number | null>(null);
  // The Arkade coins a send would spend, read like the send reads them, so the
  // sheet can tell an amount whose change the server refuses from one it takes.
  const [arkadeSendCoins, setArkadeSendCoins] = useState<Awaited<
    ReturnType<typeof readSendChangeCoins>
  > | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [localAmountLocked, setLocalAmountLocked] = useState(false);
  const [submittedAmountLocked, setSubmittedAmountLocked] = useState(false);
  // A send that failed holds the sheet still: keypad gone, Confirm replaced by
  // Try again, which only returns to the form. Nothing resubmits until the user
  // confirms again (#1546).
  const [sendFailed, setSendFailed] = useState(false);
  const failSend = useCallback((message: string) => {
    setErrorMessage(message);
    setSendFailed(true);
  }, []);
  const clearSendFailure = useCallback(() => {
    setSendFailed(false);
    setErrorMessage(null);
  }, []);
  const [overBalanceUnlock, setOverBalanceUnlock] = useState(false);
  const recipientFieldRef = useRef<TextFieldHandle>(null);
  // Manual entry is staged: recipient first (keyboard), then — after Next —
  // amount (keypad). Re-focusing the field returns to the recipient stage so
  // the system keyboard and the DS keypad never show together.
  const [recipientConfirmed, setRecipientConfirmed] = useState(false);
  const [recipientFocused, setRecipientFocused] = useState(false);
  // A Nuri username typed as the recipient is being looked up (on Next).
  const [resolvingUsername, setResolvingUsername] = useState(false);
  const usernameLookupGate = useRef(createRecipientLookupGate());
  // What the field holds right now, for a lookup that lands long after it began.
  const toAddressRef = useRef(toAddress);
  toAddressRef.current = toAddress;
  // The Nuri user a username lookup turned into the address in the field: a
  // send that goes there saves them in the address book (#1770).
  const nuriRecipientRef = useRef<{ username: string; address: string } | null>(null);
  // Any change to the recipient (typing, paste, preset) and any open/close
  // abandons a username lookup still in flight for the old one.
  useEffect(() => {
    usernameLookupGate.current.invalidate();
    setResolvingUsername(false);
  }, [toAddress, visible]);
  const [lnurlMinSats, setLnurlMinSats] = useState<number | null>(null);
  // What is on screen RIGHT NOW, for the LNURL resolution to read when it
  // lands: it may answer long after it was started, and the state it captured
  // then is not what the user is looking at.
  // The amount as the screen currently reads it, whichever field is active, for
  // callbacks that land long after they were started.
  const currentSatsRef = useRef(0);
  // The recipient's OWN ceiling. A provider may advertise less than the
  // corridor allows, and an amount above it is one the provider has already
  // declared invalid — refusing it here beats a generic failure after the
  // pay-request round trip.
  const [lnurlMaxSats, setLnurlMaxSats] = useState<number | null>(null);
  // A bank or mobile money account abroad, picked in the abroad sheet. It
  // stands in for the typed recipient: the field is empty while it is set.
  const [abroadDestination, setAbroadDestination] = useState<ZapRemitDestination | null>(null);
  const [abroadOpen, setAbroadOpen] = useState(false);
  // Which wallet actually pays. A Lightning target has no on-chain rail, so it
  // moves the whole screen — balance, minimum, hold — onto arkade even when the
  // user opened this from the on-chain row.
  const recipientIsLightning = useMemo(() => {
    // A payout abroad is paid with a BOLT11 minted at confirm time.
    if (abroadDestination) return true;
    const normalized = normalizeLightningInput(toAddress.trim());
    if (isBolt11Invoice(normalized)) return true;
    if (isLnurlPaymentInput(normalized) && !isNuriLightningAddress(normalized)) return true;
    // A phone number is paid by minting a BOLT11 for it at confirm time, so it
    // is a Lightning recipient for every purpose this flag governs — which
    // balance the screen reads, holds and spends from.
    return (
      normalizeTanzanianMobileNumber(toAddress) !== null ||
      normalizeKenyanMobileNumber(toAddress) !== null
    );
  }, [toAddress, abroadDestination]);
  const effectiveSendSource: "arkade" | "onchain" = recipientIsLightning ? "arkade" : sendSource;
  // A bolt11 with no amount, or one this screen cannot decode: recognised as an
  // invoice, but not payable on a corridor that quotes against its figure.
  const [invoiceUnpayable, setInvoiceUnpayable] = useState(false);
  // A link that answered as no Lightning payment link (a bank or shop payment
  // QR is a web link too): nothing there to pay.
  const [linkUnpayable, setLinkUnpayable] = useState(false);
  // The shilling figure the user types when the recipient is a phone number.
  // It is entry only: what the screen prices, checks and finally spends is the
  // sats the corridor quotes back for it, written into the sats field below so
  // every existing balance and corridor guard applies unchanged.
  const [remitDigits, setRemitDigits] = useState("");
  const [remitQuoting, setRemitQuoting] = useState(false);
  // An invoice already minted and shown to the user at ITS price, waiting for
  // the second press. The invoice can be dearer than the figure the amount was
  // typed against: that is a price to state and have accepted, not one to pay
  // quietly and not a reason to refuse the send.
  const [remitPendingInvoice, setRemitPendingInvoice] = useState<{
    invoice: string;
    sats: number;
    /**
     * The last moment a press may still pay this invoice in time for the
     * corridor to honour its price, epoch ms, or null when it did not say.
     * Well before the BOLT11's own expiry.
     */
    payBy?: number | null;
    /**
     * A destination that takes USDC only (a Tanzanian bank): no invoice, but
     * an accepted swap of this many sats into the exact USDC the order asks,
     * settled straight to the order's address.
     */
    swap?: {
      optionId: string;
      quoteId?: string;
      settleExact: string;
      payTo: string;
      expectedUsdc: number | null;
      /** The earlier of the order's lapse and the swap option's validity. */
      expiresAt: number | null;
    };
  } | null>(null);
  const [remitQuoteFailed, setRemitQuoteFailed] = useState(false);
  // Kenyan numbers: ZapRemit pays a named recipient, so the screen asks for
  // the name. Every ZapRemit payout is priced from its rate and method band.
  const [remitName, setRemitName] = useState("");
  const [remitNameFocused, setRemitNameFocused] = useState(false);
  const [zapTerms, setZapTerms] = useState<ZapRemitTerms | null>(null);
  // Whether the current amount lock came from an invoice, so replacing the
  // recipient releases only the lock this screen put on.
  const invoiceLockedAmountRef = useRef(false);
  const amountEditable =
    !submittedAmountLocked &&
    !sendFailed &&
    ((allowAmountEdit && !localAmountLocked) || overBalanceUnlock);
  // Decide focus-on-open from the preset recipient (stable for the whole modal
  // session), not the live value. Empty preset → focus the recipient field
  // (manual recipient entry); preset → keypad entry, nothing to focus.
  const presetRecipientEmpty = !presetAddress?.trim();
  const {
    digitsA: satsDigits,
    digitsB: fiatDigits,
    setDigitsA: setSatsDigits,
    setDigitsB: setFiatDigits,
    setInputMode,
    toggle: toggleInputMode,
    isModeA: isSatsMode,
  } = useCurrencyToggle({
    modeA: "sats" as InputMode,
    modeB: "fiat" as InputMode,
    initialMode: "sats",
    initialDigitsA: "",
    initialDigitsB: "",
    visible,
    onBeforeToggle: () => {
      setErrorMessage(null);
    },
  });
  const arkadeLightningSendActiveRef = useRef(false);
  // Which payment the running Lightning attempt pays (invoice or LNURL+amount),
  // so a repeat tap on it can be told apart from a different payment (#2004).
  const arkadeLightningSendKeyRef = useRef<string | null>(null);
  const arkadePendingIdRef = useRef<string | null>(null);
  const arkadeLocalPendingIdRef = useRef<string | null>(null);
  const arkadeSubmittedTxidRef = useRef<string | null>(null);
  const arkadeSubmittedClosedRef = useRef(false);
  const arkadeSendAttemptIdRef = useRef(0);
  const lockSubmittedAmount = useCallback(
    (submittedSats: number) => {
      const safeSats = Math.max(0, Math.trunc(Number(submittedSats) || 0));
      if (safeSats > 0) {
        setInputMode("sats");
        setSatsDigits(String(safeSats));
      }
      setSubmittedAmountLocked(true);
      try {
        recipientFieldRef.current?.blur();
      } catch {}
      try {
        Keyboard.dismiss();
      } catch {}
    },
    [setInputMode, setSatsDigits],
  );
  const closeAndNotifyRefresh = useCallback(async () => {
    try {
      EventBus.emit("bitcoin:refresh");
    } catch {}
    try {
      EventBus.emit("bitcoin:syncWallet");
    } catch {}
    try {
      onClose();
    } catch {}
  }, [onClose]);

  const removeArkadePending = useCallback(async (...ids: Array<string | null | undefined>) => {
    const unique = Array.from(
      new Set(ids.map((id) => String(id || "").trim()).filter((id) => id.length > 0)),
    );
    await Promise.all(
      unique.map(async (id) => {
        try {
          await PendingBitcoinSendsStore.remove(id);
        } catch {}
      }),
    );
  }, []);

  const handleArkadeSendAuthenticated = useCallback(
    (payload?: ArkadeLightningSendAuthenticatedPayload) => {
      if (!arkadeLightningSendActiveRef.current) return;
      if (arkadeSubmittedClosedRef.current || arkadePendingIdRef.current) return;
      const amountSats = Math.max(
        0,
        Math.trunc(Number(payload?.amountSats || payload?.finalAmountSats || 0)),
      );
      if (amountSats <= 0) return;
      bitcoinBalanceStore.holdArkadeOutgoingBalance(
        "lightning_send_authenticated",
        amountSats,
        OUTGOING_ARKADE_SEND_HOLD_TTL_MS,
      );
      const localId = `arkade-send-${arkadeSendAttemptIdRef.current}-${payload?.id || Date.now()}`;
      arkadePendingIdRef.current = localId;
      arkadeLocalPendingIdRef.current = localId;
      arkadeSubmittedClosedRef.current = true;
      void (async () => {
        try {
          await PendingBitcoinSendsStore.add({
            txid: localId,
            amountSats,
            toAddress: payload?.recipient || toAddress || null,
            local: true,
            // Lightning is an arkade-only corridor, whichever rail the sheet was
            // opened from.
            source: "arkade",
          });
          if (
            arkadePendingIdRef.current !== localId &&
            arkadeLocalPendingIdRef.current !== localId
          ) {
            await removeArkadePending(localId);
          }
        } catch (error: unknown) {
          log("Arkade authenticated pending record failed", error);
        }
        // The passkey is done but the payment is not out yet: the review keeps
        // its pending button until the send is submitted and reported.
        try {
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_authenticated status=ok kind=${payload?.kind || "lightning"} sats=${amountSats} pending_id=${localId} expected_next=send_submitted src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleArkadeSendAuthenticated`,
          );
        } catch {}
      })();
    },
    [removeArkadePending, toAddress],
  );

  const handleArkadeSendSubmitted = useCallback(
    (payload?: ArkadeLightningSendSubmittedPayload) => {
      if (!arkadeLightningSendActiveRef.current) return;
      const txid = String(payload?.txid || "").trim();
      const amountSats = Math.max(0, Math.trunc(Number(payload?.amountSats || 0)));
      if (!txid || amountSats <= 0) return;
      if (arkadeSubmittedTxidRef.current === txid) return;
      const previousPendingId = arkadeLocalPendingIdRef.current || arkadePendingIdRef.current;
      const shouldClose = !arkadeSubmittedClosedRef.current;
      arkadePendingIdRef.current = txid;
      arkadeSubmittedTxidRef.current = txid;
      arkadeSubmittedClosedRef.current = true;
      void (async () => {
        if (previousPendingId && previousPendingId !== txid) {
          await removeArkadePending(previousPendingId);
        }
        try {
          await PendingBitcoinSendsStore.add({
            txid,
            amountSats,
            toAddress: payload?.kind === "lnurl" ? payload.recipient || toAddress || null : null,
            source: "arkade",
          });
        } catch (error: unknown) {
          log("Arkade send pending record failed", error);
        }
        try {
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_submitted_modal_close status=ok kind=${payload?.kind || "lightning"} sats=${amountSats} txid=${txid.slice(0, 12)}... expected_next=balance_pending_spinner src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleArkadeSendSubmitted`,
          );
        } catch {}
        if (shouldClose) {
          await closeAndNotifyRefresh();
          return;
        }
        try {
          EventBus.emit("bitcoin:refresh");
          EventBus.emit("bitcoin:syncWallet");
        } catch {}
      })();
    },
    [closeAndNotifyRefresh, removeArkadePending, toAddress],
  );

  useEffect(() => {
    const offAuthenticated = EventBus.on<ArkadeLightningSendAuthenticatedPayload>(
      "bitcoin:sendAuthenticated",
      handleArkadeSendAuthenticated,
    );
    const offSubmitted = EventBus.on<ArkadeLightningSendSubmittedPayload>(
      "bitcoin:sendSubmitted",
      handleArkadeSendSubmitted,
    );
    return () => {
      offAuthenticated();
      offSubmitted();
    };
  }, [handleArkadeSendAuthenticated, handleArkadeSendSubmitted]);

  const scheduleSendSuccess = useCallback(
    (txId: string, saveToken?: number) => {
      // Handed over as a Nuri user (the recipient step looked them up).
      const nuri =
        nuriRecipientRef.current ??
        (person?.nuriUsername
          ? { username: person.nuriUsername, address: toAddressRef.current.trim() }
          : null);
      if (nuri && nuri.address === toAddressRef.current.trim()) {
        void rememberNuriPayment(nuri.username, [
          bitcoinDestination(nuri.address, isArkAddress(nuri.address)),
        ]).catch(() => {});
      }
      if (!onSendSuccess) return;
      const delay = Platform.OS === "ios" ? 350 : 200;
      setTimeout(() => {
        try {
          onSendSuccess(openSendSuccess(txId, saveToken));
        } catch {}
      }, delay);
    },
    [onSendSuccess, person?.nuriUsername],
  );

  // If the caller provides a preset address when opening, reflect it in the
  // field. An explicit empty string is authoritative (clears the field for the
  // manual recipient-entry path); `undefined` means "no preset".
  //
  // A scanned or handed-over `name@nuri.com` is a Nuri user whose Lightning
  // address cannot receive yet: it is swapped for the address the directory
  // lists for this sheet's rail, as a typed username is on Next.
  useEffect(() => {
    if (visible && typeof presetAddress === "string") {
      setToAddress(presetAddress.trim());
    }
  }, [visible, presetAddress]);
  // Declared after the effect that invalidates the lookup gate on every
  // recipient change, so this lookup's ticket is taken after that reset.
  useEffect(() => {
    if (!visible || typeof presetAddress !== "string") return;
    const preset = presetAddress.trim();
    if (toAddress.trim() !== preset) return;
    const username = isNuriLightningAddress(preset) ? toNuriUsername(preset) : null;
    if (!username) return;
    const ticket = usernameLookupGate.current.begin(preset);
    const stillCurrent = () => usernameLookupGate.current.isCurrent(ticket, toAddressRef.current);
    setResolvingUsername(true);
    setErrorMessage(null);
    void resolvePayRecipient(username)
      .then((recipient) => {
        if (!stillCurrent()) return;
        const destination = nuriUsernameDestination(recipient, sendSource);
        if (destination) {
          nuriRecipientRef.current = { username, address: destination };
          setToAddress(destination);
        } else setErrorMessage(t("screen.BitcoinSendScreen.errorUsernameNotFound"));
      })
      .catch(() => {
        if (stillCurrent())
          setErrorMessage(t("screen.BitcoinSendScreen.errorUsernameLookupFailed"));
      })
      .finally(() => {
        if (stillCurrent()) setResolvingUsername(false);
      });
  }, [visible, presetAddress, toAddress, sendSource]);
  useEffect(() => {
    if (!visible) {
      return;
    }

    let mounted = true;

    const loadFeesAndBalance = async () => {
      try {
        // Bind the spendable figure to the wallet the send actually debits. The
        // two balances are independent, so the Arkade summary would block a
        // funded MuSig2 wallet when Arkade is low and — worse — allow confirming
        // an on-chain send the on-chain wallet cannot cover when Arkade is high.
        // Arkade counts settled sats, INCLUDING the ones still inside the
        // server's min-expiry gap: that gap bars a VTXO as a SETTLEMENT input —
        // an offboard or a re-settle — and an offchain send never joins a batch
        // round, so it spends them like any other. Preconfirmed sats stay out:
        // those are not final yet. Counting only the first figure refused
        // Lightning payments for a day against a wallet the corridor would have
        // paid from.
        if (effectiveSendSource === "onchain") {
          const { byChannel, detail } = bitcoinBalanceStore.getSnapshot().bitcoinBalance;
          // The send builds from the one MuSig2 address the app derives, so it
          // is capped by that address's own balance. `byChannel.onchain` is the
          // sum the user owns and stays on the board; what this screen may
          // offer is the part of it attributed to that address.
          const spendable = Math.max(0, detail.onchain.spendable ?? byChannel.onchain);
          // Read before the balance is published so the two never disagree: the
          // amount entered here is what the RECIPIENT receives and the miner fee
          // comes out of the same wallet on top, so the whole balance is never
          // sendable and a max-send with no headroom failed inside the builder.
          const feeSats = await estimateOnchainSendFeeSats();
          if (mounted) {
            setOnchainSendFeeSats(feeSats);
            setBalanceSats(spendable);
            setSettleableSats(spendable);
          }
        } else {
          const summary = await getArkadeWalletSummary({
            scheduleAutoClaim: false,
            scheduleAutoRecover: false,
            scheduleAutoBoardingSweep: false,
          });
          // Spendable: settled, the settled ones still inside the server's
          // min-expiry gap, and the preconfirmed ones. All three fund an
          // offchain send — the SDK's own coin selection takes them.
          const spendable =
            (Number(summary.balanceSettledSats) || 0) +
            (Number(summary.balanceTooFreshSats) || 0) +
            (Number(summary.balancePreconfirmedSats) || 0);
          // Settleable: only the settled ones the server will accept as a
          // settlement input, which is what an on-chain exit needs.
          if (mounted) {
            setBalanceSats(Math.max(0, spendable));
            setSettleableSats(Math.max(0, Number(summary.balanceSettledSats) || 0));
          }
        }
      } catch (_e) {
        if (mounted) setInfoMessage("Balance unavailable");
      }
    };
    void loadFeesAndBalance();
    void getArkadeOnchainSendMinimumSats()
      .then((min: number) => {
        if (mounted && Number.isFinite(min) && min > 0) setOnchainMinSats(Math.trunc(min));
      })
      .catch(() => {});
    void getArkadeArkSendMinimumSats()
      .then((min: number | null) => {
        if (mounted && min !== null) setArkMinSats(min);
      })
      .catch(() => {});
    setArkadeSendCoins(null);
    if (effectiveSendSource !== "onchain") {
      void readSendChangeCoins().then((coins) => {
        if (mounted) setArkadeSendCoins(coins);
      });
    }
    return () => {
      mounted = false;
    };
  }, [visible, effectiveSendSource]);

  // The fiat side is typed and shown in the display currency, so its price is
  // read in that same currency — typed euros divide by a euro price, typed
  // dollars by a dollar price. A switch drops the old price first: a figure in
  // one currency must never be divided by a rate in the other.
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    setFiatPerBtc(null);
    void (async () => {
      try {
        const snap = await btcSpotPriceService.getFresh(fiatCode);
        if (!mounted) return;
        if (snap.valid && snap.price !== null && snap.price > 0) {
          setFiatPerBtc(snap.price);
        } else {
          setInfoMessage(t("screen.BitcoinSendScreen.infoFiatPriceUnavailable"));
        }
      } catch (_e) {
        if (mounted) setInfoMessage(t("screen.BitcoinSendScreen.infoFiatPriceUnavailable"));
      }
    })();
    return () => {
      mounted = false;
    };
  }, [visible, fiatCode]);

  // A payout destination named by a scanned code (a TanQR merchant) is the
  // recipient: the sheet opens on the amount.
  useEffect(() => {
    if (!visible || !presetPayout) return;
    setAbroadDestination(presetPayout);
    setRecipientConfirmed(true);
  }, [visible, presetPayout]);

  // If a preset amount (in sats) is provided, populate the sats field
  useEffect(() => {
    if (!visible) return;
    if (!presetAmountSats) return;
    const sats = Number(sanitizeDigits(presetAmountSats));
    if (!Number.isFinite(sats)) return;
    setSatsDigits(String(Math.max(0, Math.floor(sats))));
  }, [visible, presetAmountSats, setSatsDigits]);
  // Arkade sends carry no client-estimated onchain fee — the corridor quotes its
  // own and takes it out of what it moves. The MuSig2 rail is the opposite: it
  // pays a miner fee on top of what the recipient receives, out of the same
  // wallet, so the screen holds that much back from what it offers.
  const estimatedFeeSats = effectiveSendSource === "onchain" ? onchainSendFeeSats : 0;
  const trimmedToAddress = toAddress.trim();
  const normalizedRecipient = normalizeLightningInput(trimmedToAddress);
  const isRecipientBolt11 = isBolt11Invoice(normalizedRecipient);
  // `name@nuri.com` is a Nuri user, paid at their Arkade address: their
  // Lightning address cannot receive yet, so it never selects the LN rail.
  const isRecipientLnurl =
    isLnurlPaymentInput(normalizedRecipient) && !isNuriLightningAddress(normalizedRecipient);
  const isRecipientBitcoinAddress = isValidBitcoinAddressMainnet(trimmedToAddress);
  const isRecipientArk = isArkAddress(trimmedToAddress);
  // Arkade to a Bitcoin address runs over the Lightning corridor up to its
  // ceiling and by a collaborative exit above it, so the corridor's floor is
  // the real minimum.
  const isArkadeToBitcoinAddress =
    isRecipientBitcoinAddress &&
    !isRecipientBolt11 &&
    !isRecipientLnurl &&
    effectiveSendSource !== "onchain";
  const bitcoinAddressMinSats = isArkadeToBitcoinAddress
    ? Math.max(onchainMinSats, corridorMinSats)
    : onchainMinSats;
  // The recipient as the corridor is asked for it, or null when this is not a
  // Tanzanian or Kenyan mobile number. Null is what every branch below reads,
  // so a half-typed number never selects the rail. A destination picked in the
  // abroad sheet takes the place of a typed one.
  const tzPhone = abroadDestination ? null : normalizeTanzanianMobileNumber(trimmedToAddress);
  const kePhone =
    abroadDestination || tzPhone ? null : normalizeKenyanMobileNumber(trimmedToAddress);
  // Every payout, typed number or abroad sheet, as one destination.
  const zapDestination = useMemo(
    () =>
      abroadDestination ??
      (tzPhone
        ? tzMobileDestination(tzPhone)
        : kePhone
          ? kenyaMpesaDestination(kePhone, remitName)
          : null),
    [abroadDestination, tzPhone, kePhone, remitName],
  );
  const remitCountry: string | null = zapDestination?.country ?? null;
  // Which corridor, method and typed number prices the amount: a change starts
  // the figure over, so an invoice minted for one number never pays the next.
  const remitRailKey = zapDestination
    ? `${zapDestination.country}:${zapDestination.methodCode}:${zapDestination.currency}:${tzPhone ?? kePhone ?? ""}`
    : null;
  const isRecipientRemitPhone = remitCountry !== null;
  // A Tanzanian bank: paid by a swap into USDC, outside the Lightning band.
  const isSwapPayout = paysBySwap(zapDestination);
  const remitCurrency = zapDestination?.currency ?? "TZS";
  const zapCountry = zapDestination?.country ?? null;
  const zapMethod = zapDestination?.methodCode ?? null;
  const zapProvider = zapDestination?.provider ?? null;
  const remitAmount = useMemo(() => {
    const parsed = Number(sanitizeDigits(remitDigits));
    return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
  }, [remitDigits]);
  // The service's own band for the method. Out of it, the quote would be refused.
  const zapBandLabel =
    zapDestination && zapTerms !== null && remitAmount > 0
      ? remitAmount < zapTerms.min
        ? t("screen.BitcoinSendScreen.remitMinimum", {
            amount: groupCount(zapTerms.min),
            currency: remitCurrency,
          })
        : remitAmount > zapTerms.max
          ? t("screen.BitcoinSendScreen.remitMaximum", {
              amount: groupCount(zapTerms.max),
              currency: remitCurrency,
            })
          : null
      : null;

  // A scanned or pasted invoice already fixes the amount and the payee, so the
  // corridor quote can be fetched while the user reviews it instead of after
  // they confirm. Read-only (no order, no signature, no prompt), used at most
  // once and only for this exact invoice; dropped when the sheet closes.
  // Its price is also what the review states: what leaves, what the invoice pays.
  const [lightningCost, setLightningCost] = useState<{
    invoice: string;
    paySats: number;
    receiveSats: number;
  } | null>(null);
  // The invoice whose price has answered, with or without a figure: a review
  // that is the whole screen (over the scanner) waits for it, so its rows do
  // not change under the user.
  const [pricedInvoice, setPricedInvoice] = useState<string | null>(null);
  useEffect(() => {
    if (!visible || !isRecipientBolt11) return;
    let live = true;
    const handle = setTimeout(() => {
      void prefetchArkadeLightningQuote(normalizedRecipient).then((cost) => {
        if (!live) return;
        if (cost) setLightningCost({ invoice: normalizedRecipient, ...cost });
        setPricedInvoice(normalizedRecipient);
      });
    }, 300);
    // A price that does not answer must not hold that review back for long.
    const cap = setTimeout(() => {
      if (live) setPricedInvoice(normalizedRecipient);
    }, PRICE_WAIT_CAP_MS);
    return () => {
      live = false;
      clearTimeout(handle);
      clearTimeout(cap);
    };
  }, [visible, isRecipientBolt11, normalizedRecipient]);
  useEffect(() => {
    if (!visible) clearPrefetchedArkadeIntentsLightningQuote();
  }, [visible]);

  // The recipient decides which figure caps the send. A Bitcoin address used to
  // be bound by what may be SETTLED, because the only way out was the offboard
  // and it can spend nothing else. The corridor changed that: it pays a BOLT11,
  // which spends the balance the same way any offchain send does, so fresh and
  // preconfirmed sats can leave through it.
  //
  // So the cap is whichever rail can carry the money, which is NOT a single
  // figure: above the corridor floor the whole balance is reachable, below it
  // only the settleable part is. Taking the larger of the two keeps both sends
  // possible; `sendsOverCorridor` then decides which one actually runs, and
  // `spendSats` reserves the corridor's fee when it does.
  const maxSpendableSats = useMemo(() => {
    if (!isRecipientBitcoinAddress) {
      if (balanceSats === null) return null;
      return Math.max(0, balanceSats - estimatedFeeSats);
    }
    if (balanceSats === null && settleableSats === null) return null;
    const viaOffboard = settleableSats ?? 0;
    // The corridor can only take the balance if the floor is reachable at all.
    const viaCorridor = (balanceSats ?? 0) >= corridorMinSats ? (balanceSats ?? 0) : 0;
    return Math.max(0, Math.max(viaOffboard, viaCorridor) - estimatedFeeSats);
  }, [balanceSats, settleableSats, isRecipientBitcoinAddress, estimatedFeeSats, corridorMinSats]);
  // The Ark server refuses any output under its `vtxoMinAmount`, the change
  // included. The figure SHOWN for an Arkade balance is therefore the balance
  // less that floor: every amount up to it can go out (the send adds a coin
  // when the change would be too small). It is a promise, not a ceiling: what
  // a given amount can actually do is decided from the coins below.
  const arkadeChangeReserveSats =
    effectiveSendSource !== "onchain" && arkMinSats !== null ? arkMinSats : 0;
  // Current sats — derived from active input mode
  const currentSats = useMemo(() => {
    return satsFromAmountEntry(isSatsMode, satsDigits, fiatDigits, fiatPerBtc);
  }, [isSatsMode, satsDigits, fiatDigits, fiatPerBtc]);
  currentSatsRef.current = currentSats;
  // Which rail this particular send takes. Keyed on the ENTERED AMOUNT, not the
  // balance: a wallet holding 20,000 fresh sats sending 3,000 is below the
  // corridor floor, so the offboard runs — and the offboard cannot spend fresh
  // vtxos, which is the too-fresh failure a balance-keyed flag would wave
  // through after the screen had already accepted the amount.
  const sendsOverCorridor = useMemo(
    () => currentSats >= corridorMinSats,
    [currentSats, corridorMinSats],
  );
  // Its price is what the review states: the sats leaving, what the address gets.
  const [corridorCost, setCorridorCost] = useState<{
    address: string;
    sats: number;
    sendSats: number;
    receiveSats: number;
  } | null>(null);
  // What the review currently shows leaving the wallet for an Arkade send to a
  // Bitcoin address. The send binds it: a replacement quote may not debit more
  // than the user confirmed (#2063).
  const reviewedDebitRef = useRef<number | null>(null);
  // An Arkade send to a Bitcoin address: the address and amount are known
  // before the user confirms, so the corridor quote runs while they review it
  // (as a scanned invoice's does) instead of after the tap. Read-only, used at
  // most once and only for exactly this address, amount and wallet.
  useEffect(() => {
    if (!visible || !isArkadeToBitcoinAddress || abroadDestination) return;
    if (currentSats < bitcoinAddressMinSats) return;
    // Above the corridor's ceiling the payment leaves by exit: no corridor price.
    if (currentSats > lightningSendLimits.maxSats) return;
    let live = true;
    const handle = setTimeout(() => {
      void (async () => {
        const owner = await getEthereumAddress().catch((): null => null);
        if (!owner) return;
        const cost = await prefetchArkadeToBitcoinQuote({
          toAddress: trimmedToAddress,
          sats: currentSats,
          owner,
          // A send to someone's address: the entered amount is what they get.
          amountSide: "recipient",
        });
        if (live && cost) {
          setCorridorCost({ address: trimmedToAddress, sats: currentSats, ...cost });
        }
      })();
    }, 600);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [
    visible,
    isArkadeToBitcoinAddress,
    abroadDestination,
    trimmedToAddress,
    currentSats,
    bitcoinAddressMinSats,
    lightningSendLimits.maxSats,
  ]);
  useEffect(() => {
    if (!visible) clearPrefetchedArkadeToBitcoinQuote();
  }, [visible]);
  // What the wallet actually has to cover. A Lightning target funds a lockup
  // carrying the invoice's sats PLUS the corridor's spread, so comparing the
  // invoice amount alone left an amount near the full balance enabled — it
  // created the order and then failed the service's own funding check.
  //
  // A Bitcoin address on the corridor is the same shape: what the recipient
  // gets is the entered figure, the provider's spread rides on top, and the
  // Intents lockup adds its fee again. Without this, Max passed the check and
  // then failed after confirmation.
  // What leaves the wallet for an entered amount on this recipient's route.
  // Above the corridor's ceiling (the live Lightning send maximum) the same
  // payment leaves by a collaborative exit, which costs the operator's exit
  // fees instead of the spread.
  const spendRoute = useMemo<SendSpendRoute>(
    () => ({
      swapPayout: isSwapPayout,
      lightning: isRecipientBolt11 || isRecipientLnurl || isRecipientRemitPhone,
      arkadeToBitcoinAddress: isArkadeToBitcoinAddress,
      corridorMinSats,
      corridorMaxSats: lightningSendLimits.maxSats,
      exitSpend:
        isArkadeToBitcoinAddress && exitCost
          ? (sats: number) => exitSpendSats(sats, trimmedToAddress, exitCost)
          : null,
      exitMaxSats:
        isArkadeToBitcoinAddress && exitCost ? exitMaxSats(trimmedToAddress, exitCost) : null,
    }),
    [
      isSwapPayout,
      isRecipientBolt11,
      isRecipientLnurl,
      isRecipientRemitPhone,
      isArkadeToBitcoinAddress,
      corridorMinSats,
      lightningSendLimits.maxSats,
      exitCost,
      trimmedToAddress,
    ],
  );
  const spendForAmount = useCallback(
    (sats: number): number => sendSpendSats(sats, spendRoute),
    [spendRoute],
  );
  const spendSats = useMemo(() => spendForAmount(currentSats), [spendForAmount, currentSats]);
  // The figure the screen states as available is the largest amount that can
  // be ENTERED: what leaves the wallet for it (spread and lockup fee on top)
  // has to fit. Stating the balance itself let the user type the shown figure
  // and be refused for it (#1709).
  const availableSatsDisplay = useMemo(() => {
    if (maxSpendableSats === null) return null;
    const budget =
      arkadeChangeReserveSats > 0
        ? sendableFromArkadeBalance(maxSpendableSats, arkadeChangeReserveSats)
        : maxSpendableSats;
    return budget === null ? null : maxSendableSats(budget, spendRoute);
  }, [maxSpendableSats, arkadeChangeReserveSats, spendRoute]);
  // The most an exact-amount send to a Bitcoin address may debit from Arkade:
  // the recipient gets the entered figure, so the corridor's costs must fit
  // in what is left (#2060). Null while the balance is unknown.
  const arkadeDebitBudgetSats = useMemo(() => {
    if (maxSpendableSats === null) return null;
    return arkadeChangeReserveSats > 0
      ? sendableFromArkadeBalance(maxSpendableSats, arkadeChangeReserveSats)
      : maxSpendableSats;
  }, [maxSpendableSats, arkadeChangeReserveSats]);
  // The largest amount this wallet's own coins can send when `sats` would leave
  // change under the node's floor, or null when `sats` can go out. Planned
  // from the same coins and in the same order as the send itself, so an exact
  // spend (1,000 out of a 1,000 and a 200 coin) is never refused, and the
  // single-coin case (3,970 out of 4,139) is refused here instead of after
  // the passkey. Unknown coins or floor decide nothing: the send re-checks.
  const changeRefusalMaxFor = useCallback(
    (sats: number): number | null => {
      if (effectiveSendSource === "onchain" || isRecipientBitcoinAddress) return null;
      if (arkMinSats === null || arkadeSendCoins === null || !(sats > 0)) return null;
      const plan = planSendChangeSplit(arkadeSendCoins, sats, arkMinSats);
      return plan.kind === "refuse" ? plan.maxSendableSats : null;
    },
    [effectiveSendSource, isRecipientBitcoinAddress, arkMinSats, arkadeSendCoins],
  );
  const changeRefusalMaxSats = useMemo(
    () => changeRefusalMaxFor(spendSats),
    [changeRefusalMaxFor, spendSats],
  );
  const exceedsBalance = useMemo(() => {
    if (changeRefusalMaxSats !== null) return true;
    if (maxSpendableSats == null) return false;
    return spendSats > maxSpendableSats;
  }, [spendSats, maxSpendableSats, changeRefusalMaxSats]);
  // The amount an over-balance entry is told it may send: the stated figure,
  // or the one the coins allow when the change would fall under the floor. A
  // change refusal names what may LEAVE the wallet; the spread and lockup fee
  // on top are taken off, or the named figure is refused in its turn.
  const exceedsBalanceMaxSats = useMemo(() => {
    if (changeRefusalMaxSats !== null) {
      return maxAmountForSpend(changeRefusalMaxSats, spendForAmount);
    }
    return availableSatsDisplay;
  }, [changeRefusalMaxSats, spendForAmount, availableSatsDisplay]);
  // A Bitcoin send BELOW the corridor floor runs on the offboard, which can
  // only spend settled vtxos. The cap above is the larger of the two rails, so
  // this case has to be named separately or the screen accepts an amount the
  // offboard then refuses with the too-fresh error, after confirmation.
  const exceedsSettleableForOffboard = useMemo(() => {
    if (!isRecipientBitcoinAddress || sendsOverCorridor) return false;
    if (settleableSats == null) return false;
    return spendSats > Math.max(0, settleableSats - estimatedFeeSats);
  }, [isRecipientBitcoinAddress, sendsOverCorridor, settleableSats, spendSats, estimatedFeeSats]);
  // The two amount rows flip together: number and the same currency image used
  // on the home cards. Text codes beside the number are redundant here.
  const secondaryAmount = useMemo(() => {
    if (isRecipientRemitPhone) {
      // Nothing quoted yet is not "0 sats" — a zero here reads as a free send.
      return currentSats > 0 ? groupCount(currentSats) : "\u2014";
    }
    return bitcoinSecondaryAmount(isSatsMode, currentSats, fiatPerBtc);
  }, [isSatsMode, currentSats, fiatPerBtc, isRecipientRemitPhone]);

  useLiveBtcPrice(visible, fiatCode, satsDigits, fiatDigits, setFiatPerBtc);

  const handlePasteRecipient = useCallback(async () => {
    // Invalidate before awaiting the clipboard: a username lookup landing
    // during that wait must not advance the sheet for the recipient being
    // replaced.
    usernameLookupGate.current.invalidate();
    setResolvingUsername(false);
    try {
      const text = await Clipboard.getStringAsync();
      const raw = (text || "").trim();
      if (!raw) return;
      const parsed = parseBitcoinUri(raw);
      // BIP21 `ark=<ark1…>` extension takes highest precedence: route through
      // the Ark address instead of the on-chain fallback. Carry a bip21 amount
      // if present, mirroring the on-chain branch below.
      if (parsed?.ark) {
        const arkAddr = parsed.ark.trim();
        if (!isArkAddress(arkAddr)) {
          // BIP21 ark= present but invalid: reject rather than downgrading to
          // the on-chain rail.
          setErrorMessage(t("screen.BitcoinSendScreen.errorInvalidAddress"));
          return;
        }
        setToAddress(arkAddr);
        if (parsed.amountSats != null) {
          setInputMode("sats");
          setSatsDigits(String(parsed.amountSats));
          setLocalAmountLocked(true);
        } else {
          setLocalAmountLocked(false);
        }
        return;
      }
      // BIP21 + BOLT-11 unified URI: prefer the lightning fallback. The
      // confirm-time classifier routes bolt11/lnurl automatically; bolt11
      // carries its own amount so lock it.
      if (parsed?.lightning) {
        setToAddress(parsed.lightning);
        setLocalAmountLocked(isBolt11Invoice(parsed.lightning));
        return;
      }
      if (parsed) {
        setToAddress(parsed.address.trim());
        if (parsed.amountSats != null) {
          setInputMode("sats");
          setSatsDigits(String(parsed.amountSats));
          setLocalAmountLocked(true);
        } else {
          setLocalAmountLocked(false);
        }
        return;
      }
      setToAddress(raw);
      setLocalAmountLocked(false);
    } catch {}
  }, [setInputMode, setSatsDigits]);

  const handleRemitDigitsChange = useCallback((raw: string) => {
    setRemitDigits(sanitizeDigits(raw));
    setErrorMessage(null);
  }, []);
  const handleSatsChange = useCallback(
    (raw: string) => {
      if (!amountEditable) return;
      const sanitized = sanitizeDigits(raw);
      setSatsDigits(sanitized);
      setErrorMessage(null);
      setInfoMessage(null);
    },
    [amountEditable, setSatsDigits],
  );

  const handleFiatChange = useCallback(
    (raw: string) => {
      if (!amountEditable) return;
      const sanitized = sanitizeFiatDigits(raw);
      setFiatDigits(sanitized);
      setErrorMessage(null);
      setInfoMessage(null);
    },
    [amountEditable, setFiatDigits],
  );

  // Keypad → the mode-specific sanitizing handlers.
  const { handleDigit, handleDecimal, handleDelete } = useKeypadEntry({
    // On the phone rail the keypad types shillings, never sats: the sats field
    // is written by the quote and is not the user's to edit.
    isModeA: isRecipientRemitPhone ? true : isSatsMode,
    digitsA: isRecipientRemitPhone ? remitDigits : satsDigits,
    digitsB: fiatDigits,
    onChangeA: isRecipientRemitPhone ? handleRemitDigitsChange : handleSatsChange,
    onChangeB: handleFiatChange,
  });

  const describeRemitRefusal = useCallback(
    (refusal: RemitInvoiceRefusal): string => {
      switch (refusal) {
        case "amount_missing":
          return t("screen.BitcoinSendScreen.errorInvoiceAmountMissing");
        case "exceeds_balance":
          return t("screen.BitcoinSendScreen.errorExceedsBalance");
        case "below_corridor_minimum":
          return t("screen.BitcoinSendScreen.minimumSatsLabel", {
            amount: String(lightningSendLimits.minSats),
          });
        case "above_corridor_maximum":
          return t("screen.BitcoinSendScreen.maximumSatsLabel", {
            amount: groupCount(lightningSendLimits.maxSats),
          });
        default:
          return t("screen.BitcoinSendScreen.errorSendFailed");
      }
    },
    [lightningSendLimits.minSats, lightningSendLimits.maxSats],
  );

  // `prepared`: the review runs this while it is read (see usePreparedReview).
  // The send goes up to its passkey, or with none up to its broadcast, and
  // waits there for the review's tap. Until that tap nothing shows: no pill,
  // no held balance, no pending button.
  const preparedConsentRef = useRef<ReviewConsent | null>(null);
  const handleConfirm = useCallback(() => {
    // Handed over by the review right before it calls this.
    const prepared = preparedConsentRef.current ?? undefined;
    preparedConsentRef.current = null;
    paymentTimingStart("send");
    // The "Save as contact" attempt this send is confirmed with: reported back
    // with its success, whatever the screen shows by then.
    const saveToken = saveContact?.token;
    let live = !prepared;
    const atConfirm: Array<() => void> = [];
    const whenLive = (show: () => void) => {
      if (live) show();
      else atConfirm.push(show);
    };
    prepared?.whenConfirmed().then(
      () => {
        live = true;
        setBusy(true);
        for (const show of atConfirm.splice(0)) show();
      },
      () => {},
    );
    // Closing the review, or a preparation gone stale, is no failure.
    const quietStop = (error: unknown) =>
      isUserCancelledAuth(error) || isReviewConsentExpired(error);
    const run = async () => {
      console.log("[BitcoinSendScreen] handleConfirm", {
        sats: currentSats,
      });

      const addr = toAddress.trim();
      const lightningRequest = normalizeLightningInput(addr);
      const isArk = isArkAddress(addr);
      if (!isArk && addr.toLowerCase().startsWith("ark1")) {
        setErrorMessage(t("screen.BitcoinSendScreen.errorInvalidAddress"));
        recipientFieldRef.current?.focus();
        return;
      }
      const isBolt11 = !isArk && isBolt11Invoice(lightningRequest);
      const isLnurl =
        !isArk &&
        isLnurlPaymentInput(lightningRequest) &&
        !isNuriLightningAddress(lightningRequest);
      // Read again here rather than from render state: this runs after an await
      // chain, and the rail that gets paid must be the one this string names.
      // A destination from the abroad sheet has no string; it is the state.
      const tzRecipient = isArk || abroadDestination ? null : normalizeTanzanianMobileNumber(addr);
      const keRecipient =
        isArk || tzRecipient || abroadDestination ? null : normalizeKenyanMobileNumber(addr);
      const zapRecipient =
        abroadDestination ??
        (tzRecipient
          ? tzMobileDestination(tzRecipient)
          : keRecipient
            ? kenyaMpesaDestination(keRecipient, remitName)
            : null);
      const isRemit = zapRecipient !== null;
      // An earlier tap on this sheet is still paying over Lightning (#2004) and
      // owns the shared pill and send refs. No other target may start before it
      // ends: every branch below hands off to the pill or resets those refs.
      // A repeat of the same payment closes quietly, anything else says why.
      if (arkadeLightningSendActiveRef.current) {
        const requestedKey =
          isBolt11 && !isRemit
            ? `bolt11:${lightningRequest}`
            : isLnurl && !isRemit
              ? `lnurl:${lightningRequest}:${currentSats}`
              : null;
        if (requestedKey !== null && arkadeLightningSendKeyRef.current === requestedKey) {
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_already_in_progress status=deferred why=earlier_attempt_running src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
          );
          await closeAndNotifyRefresh();
          return;
        }
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_other_payment_running status=refused why=earlier_attempt_running src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        failSend(t("screen.BitcoinSendScreen.errorLightningSendStillRunning"));
        return;
      }
      // The check above runs once, before several awaits. A Lightning attempt
      // started on another tap during one of them owns the pill and refs by
      // the time this run resumes, so every branch that awaited rechecks here
      // right before it hands off to the pill.
      const lightningAttemptStartedMeanwhile = (): boolean => {
        if (!arkadeLightningSendActiveRef.current) return false;
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_other_payment_running status=refused why=earlier_attempt_running phase=after_prepare src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        failSend(t("screen.BitcoinSendScreen.errorLightningSendStillRunning"));
        return true;
      };
      log(
        `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_pressed status=start sats=${currentSats} target=${isArk ? "ark_send" : isBolt11 ? "bolt11" : isLnurl ? "lnurl" : addr ? "bitcoin_onchain" : "missing"} amount_source=${isBolt11 ? "bolt11_invoice" : "ui_amount"} expected_next=validate_send_target src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
      );
      if (!addr && !abroadDestination) {
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=missing_target expected_next=user_enters_recipient src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        setErrorMessage(t("screen.BitcoinSendScreen.errorInvalidAddress"));
        return;
      }
      // A bolt11 invoice carries its own amount, so the keypad figure is not
      // what gets paid and an empty one is not a reason to stop.
      if (!isBolt11 && currentSats <= 0) {
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=amount_required target=${isLnurl ? "lnurl" : "bitcoin_onchain"} expected_next=user_enters_amount src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        setErrorMessage(t("screen.BitcoinSendScreen.errorAmountGreaterThanZero"));
        return;
      }
      // An ark recipient gets a new VTXO, which the node refuses below its floor.
      // Say the floor here instead of after the passkey prompt.
      if (isArk && isBelowVtxoMinimum(currentSats, arkMinSats)) {
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=below_vtxo_minimum sats=${currentSats} min_sats=${arkMinSats} target=ark_send expected_next=user_enters_minimum_amount src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        setErrorMessage(
          t("screen.BitcoinSendScreen.minimumSatsLabel", { amount: String(arkMinSats) }),
        );
        return;
      }
      // A send above the spendable figure fails at settlement, after a passkey
      // prompt — stop it here.
      // The recipient's own ceiling, enforced where the send is actually
      // dispatched and not only on the button. A provider that advertises less
      // than the corridor has already declared a larger amount invalid.
      // A Tanzanian bank is paid by a swap, not over Lightning: its quote is its limit.
      // An Arkade-funded send to a Bitcoin address pays a Lightning invoice of
      // exactly this figure, so the same ceiling holds. Without it the order
      // was committed and the funding refused after the sheet had closed.
      const arkadeToBitcoinAddress =
        !isArk &&
        !isBolt11 &&
        !isLnurl &&
        !isRemit &&
        effectiveSendSource !== "onchain" &&
        isValidBitcoinAddressMainnet(addr);
      // Above the Lightning ceiling an Arkade payment to a Bitcoin address
      // leaves by a collaborative exit, which that ceiling does not bind.
      const arkadeExitOverCap = arkadeToBitcoinAddress && currentSats > lightningSendLimits.maxSats;
      if (
        isBolt11 ||
        isLnurl ||
        (arkadeToBitcoinAddress && !arkadeExitOverCap) ||
        (isRemit && !paysBySwap(zapRecipient))
      ) {
        const ceiling = Math.min(
          isLnurl ? (lnurlMaxSats ?? lightningSendLimits.maxSats) : lightningSendLimits.maxSats,
          lightningSendLimits.maxSats,
        );
        if (currentSats > ceiling) {
          setErrorMessage(
            t("screen.BitcoinSendScreen.maximumSatsLabel", { amount: groupCount(ceiling) }),
          );
          return;
        }
      }
      // Below the corridor floor this send runs on the offboard, which cannot
      // spend fresh vtxos. Refuse here rather than after the passkey prompt.
      if (exceedsSettleableForOffboard && settleableSats !== null) {
        setErrorMessage(
          t("screen.BitcoinSendScreen.maxAvailableLabel", {
            amount: groupCount(Math.max(0, settleableSats - estimatedFeeSats)),
          }),
        );
        return;
      }
      if (exceedsBalance) {
        setErrorMessage(
          exceedsBalanceMaxSats !== null && exceedsBalanceMaxSats > 0
            ? t("screen.BitcoinSendScreen.maxAvailableLabel", {
                amount: groupCount(exceedsBalanceMaxSats),
              })
            : t("screen.BitcoinSendScreen.errorExceedsBalance"),
        );
        return;
      }
      // Onchain recipient must be a valid mainnet BTC address. Without the guard
      // a garbage address falls through to the dispatch and fails late/opaquely
      // after a passkey prompt. Reject inline instead (same treatment as an
      // empty recipient).
      if (!isArk && !isBolt11 && !isLnurl && !isRemit && !isValidBitcoinAddressMainnet(addr)) {
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=invalid_bitcoin_address target=bitcoin_onchain expected_next=user_fixes_recipient src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        setErrorMessage(t("screen.BitcoinSendScreen.errorInvalidAddress"));
        return;
      }
      if (
        !isBolt11 &&
        !isLnurl &&
        isValidBitcoinAddressMainnet(addr) &&
        // The same live figure the label states. Comparing against the constant
        // here refused a send the screen had just called valid, and quoted the
        // server's number back while enforcing the old one.
        currentSats < bitcoinAddressMinSats
      ) {
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=below_onchain_minimum sats=${currentSats} min_sats=${bitcoinAddressMinSats} target=bitcoin_onchain expected_next=user_enters_minimum_amount src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        setErrorMessage(
          t("screen.BitcoinSendScreen.minimumSatsLabel", {
            amount: String(bitcoinAddressMinSats),
          }),
        );
        return;
      }
      // The on-chain rail spends the MuSig2 wallet through its own signing
      // round, not the arkade provider. Split before the dispatch below so
      // neither path can debit the other's balance.
      //
      // A Lightning recipient never takes this branch, whichever balance the
      // source picker last landed on: the MuSig2 wallet has no Lightning rail,
      // and handing it an invoice as `toAddress` would build a P2TR spend to a
      // string that is not an address. Only the arkade corridor pays these, and
      // `effectiveSendSource` has already moved the balance this screen reads
      // and holds to match.
      if (effectiveSendSource === "onchain") {
        try {
          if (!prepared) setBusy(true);
          setErrorMessage(null);
          setInfoMessage(null);
          lockSubmittedAmount(currentSats);
          whenLive(handOffToPill);
          const result = await sendBitcoinOnchainFromMusig2({
            toAddress: addr,
            amountSats: currentSats,
          });
          // Out: Completed is the moment its pending row clears.
          movePillRef.current?.settleByRows(result.txid);
          movePillRef.current = null;
          // The same "Sending" row the arkade corridor writes: this sheet closes
          // on success and the on-chain rail's own history takes a confirmation
          // to catch up, so without a row the broadcast leaves no trace at all.
          // Cleared by the reconciler once the tx confirms.
          if (result.txid) {
            void PendingBitcoinSendsStore.add({
              txid: result.txid,
              amountSats: currentSats,
              toAddress: addr,
              source: "onchain",
            }).catch(() => {});
          }
          await closeAndNotifyRefresh();
          scheduleSendSuccess(result.txid, saveToken);
        } catch (e: unknown) {
          // Nothing left the wallet: the sheet comes back with the reason.
          takeBackFromPill();
          setSubmittedAmountLocked(false);
          if (!quietStop(e)) {
            failSend(errMsgText(e, t("screen.BitcoinSendScreen.errorSendFailed")));
          }
        } finally {
          setBusy(false);
        }
        return;
      }
      // ARKADE CORRIDOR → EXTERNAL ON-CHAIN BITCOIN ADDRESS.
      // The recipient is a plain on-chain Bitcoin address and the source is the
      // arkade balance. Up to the Lightning ceiling route Lightning→Bitcoin
      // (above it the exit below pays the address): commit a BTC_LN→BTC
      // SwapKit order (settleTarget = the recipient address) and fund it by
      // paying the bound Lightning invoice out of arkade. It runs as a tracked
      // order — this sheet closes on accept and the pill + BTC-leg pending row
      // report progress, exactly like a stable→BTC swap.
      if (
        !isArk &&
        !isBolt11 &&
        !isLnurl &&
        !isRemit &&
        !arkadeExitOverCap &&
        isValidBitcoinAddressMainnet(addr)
      ) {
        const owner = await getEthereumAddress();
        if (!owner) {
          failSend(t("screen.BitcoinSendScreen.errorSendFailed"));
          return;
        }
        if (lightningAttemptStartedMeanwhile()) return;
        // Success is claimed only once an ORDER EXISTS. Firing it before the
        // quote+commit round-trip showed the user a sent payment that a
        // rejection then swallowed — no order, no pill, nothing to reconcile.
        // The commit is the cheap half (the funding action runs in the
        // background after it), so awaiting it costs a moment and buys an
        // honest outcome.
        try {
          if (!prepared) setBusy(true);
          setErrorMessage(null);
          setInfoMessage(null);
          lockSubmittedAmount(currentSats);
          whenLive(handOffToPill);
          const { orderId } = await sendArkadeToBitcoinViaLightning({
            toAddress: addr,
            sats: currentSats,
            owner,
            // The address receives exactly the entered amount; fees come on
            // top and must fit the balance, or nothing is committed (#2060).
            amountSide: "recipient",
            maxDepositSats: arkadeDebitBudgetSats,
            reviewedDebitSats: reviewedDebitRef.current,
            // Prepared: the order exists but shows and holds nothing, and its
            // funding waits for the review's tap.
            ...(prepared ? { consent: { given: prepared.given } } : {}),
          });
          if (prepared) await prepared.whenConfirmed();
          // The order exists; the wallet funds it next (the passkey). The review
          // keeps its pending button until that is out, then the order's own
          // pill carries it and the app may be closed.
          await whenPaidOrCap(orderId);
          movePillRef.current?.handedOff();
          movePillRef.current = null;
        } catch (error: unknown) {
          takeBackFromPill();
          setSubmittedAmountLocked(false);
          if (error instanceof ArkadeToBtcExactOutputError) {
            // Refused before any order: say why instead of sending less, or
            // more than the review showed.
            if (error.reason === "repriced" && error.newCost) {
              // The review now shows the new price; nothing goes out until the
              // user confirms that figure.
              setCorridorCost({ address: addr, sats: currentSats, ...error.newCost });
              failSend(t("screen.BitcoinSendScreen.errorPriceChanged"));
              return;
            }
            failSend(
              t(
                error.reason === "exceeds_budget"
                  ? "screen.BitcoinSendScreen.errorExceedsBalance"
                  : "screen.BitcoinSendScreen.errorExactAmountUnavailable",
              ),
            );
            return;
          }
          // A cancelled passkey is the user's own decision, not a failure.
          if (!quietStop(error)) {
            const isRefused =
              (error instanceof SwapKitV2Error && error.code === "provider_refused") ||
              /solver refused|exposure_cap|provider_at_capacity|insufficient_float/i.test(
                error instanceof Error ? error.message : String(error),
              );
            if (isRefused) {
              // The partner is full: nothing was funded. Say so; the user
              // decides whether to try again or send another way.
              failSend(t("screen.BitcoinSendScreen.errorSendPartnerFull"));
              return;
            }
            failSend(errMsgText(error, t("screen.BitcoinSendScreen.errorSendFailed")));
          }
          return;
        } finally {
          setBusy(false);
        }
        // Committed: the tracked order owns it from here and raises the pill +
        // Bitcoin-rail pending row.
        await closeAndNotifyRefresh();
        return;
      }
      // Set only once this run claims the shared pill and event refs (right at
      // its handOffToPill). A run that returns earlier, e.g. a remit price
      // fetch that resolves after the sheet started another payment, never
      // owned them and must not reset the newer attempt's refs (#2004).
      let ownsSendAttempt = false;
      try {
        if (!prepared) setBusy(true);
        setErrorMessage(null);
        setInfoMessage(null);
        lockSubmittedAmount(currentSats);
        // The phone rail has no payable string until now: the corridor mints a
        // BOLT11 for this shilling amount and this number, and pays the phone
        // out itself once that invoice settles. Minting moves no money, so a
        // user who stops here has sent nothing.
        let remitInvoice: string | null = null;
        // The corridor's own pay-by moment, rechecked where the sats move.
        let remitPayBy: number | null = null;
        if (zapRecipient) {
          // A press on this rail either fetches a price or pays one that has
          // already been shown — never both. The button for the first press
          // says price, so it must not be able to move money, whatever the
          // invoice turns out to cost. Deciding that by comparing the invoice
          // against the quote let an equal or cheaper invoice pay straight from
          // the quote button.
          // A bank swap whose order or quote has lapsed is never executed:
          // this press fetches a fresh order and quote and shows them again.
          // So is an invoice whose price hold is too close to its end for the
          // payment to land in time: ZapRemit fails a payout funded after its
          // quote lock, though the invoice itself still settles.
          const pending =
            (remitPendingInvoice?.swap && tzPaymentLapsed(remitPendingInvoice.swap.expiresAt)) ||
            remitPayByPassed(remitPendingInvoice?.payBy)
              ? null
              : remitPendingInvoice;
          if (remitPressOutcome(pending !== null) === "show_price") {
            let created: {
              invoice: string;
              receiverName: string;
              /** Absent where the invoice's own expiry is the deadline. */
              payBy?: number | null;
            };
            if (keRecipient && !remitName.trim()) {
              throw new Error(t("screen.BitcoinSendScreen.remitNameLabel"));
            }
            if (zapBandLabel) throw new Error(zapBandLabel);
            let invoice: string;
            let payBy: number | null = null;
            let receiverName = zapRecipient.summary;
            if (zapRecipient.provider === "tz") {
              // A failed payout refunds to the user's own Lightning address
              // (Lightning-paid) or Base address (the swap's sender is the
              // solver, so the service cannot refund to it).
              const order = await createTzOrder(
                remitAmount,
                zapRecipient.recipient,
                await ownRemitRefundTargets(),
              );
              receiverName = order.receiverName ?? zapRecipient.summary;
              if (order.invoice) {
                invoice = order.invoice;
                payBy = tzPayBy(order.expiresAt);
              } else if (order.usdc && paysBySwap(zapRecipient)) {
                // USDC only (a bank): swap the sats into the order's exact
                // USDC, settled straight to its address. The server prices
                // the deposit for that exact amount; nothing moves yet.
                const owner = await getEthereumAddress();
                const refundAddress = await btcRailRefundAddress("BTC_ARKADE", "arkade");
                if (!owner || !refundAddress) {
                  throw new Error(t("screen.BitcoinSendScreen.errorSendFailed"));
                }
                const { options } = await quoteV2BtcToStable({
                  rail: "BTC_ARKADE",
                  toStable: "USDC_BASE",
                  sats: 0,
                  owner,
                  settleTarget: order.usdc.payTo,
                  refundAddress,
                  settleExact: order.usdc.amount,
                });
                const option = options[0];
                if (!option || !(option.sats > 0)) {
                  throw new Error(t("screen.BitcoinSendScreen.errorRemitRateUnavailable"));
                }
                if (maxSpendableSats !== null && option.sats > maxSpendableSats) {
                  throw new Error(t("screen.BitcoinSendScreen.errorExceedsBalance"));
                }
                setRemitPendingInvoice({
                  invoice: "",
                  sats: option.sats,
                  swap: {
                    optionId: option.optionId,
                    ...(option.quoteId ? { quoteId: option.quoteId } : {}),
                    settleExact: order.usdc.amount,
                    payTo: order.usdc.payTo,
                    expectedUsdc: option.expectedUsdc,
                    expiresAt:
                      [order.expiresAt, option.validUntilMs]
                        .filter((v): v is number => v !== null)
                        .sort((a, b) => a - b)[0] ?? null,
                  },
                });
                setSubmittedAmountLocked(false);
                setInputMode("sats");
                setSatsDigits(String(option.sats));
                setInfoMessage(
                  t("screen.BitcoinSendScreen.remitConfirmTo", { name: receiverName }),
                );
                return;
              } else {
                throw new Error(t("screen.BitcoinSendScreen.errorRemitRateUnavailable"));
              }
            } else {
              const zap = await createZapRemitLightningInvoice({
                country: zapRecipient.country,
                methodCode: zapRecipient.methodCode,
                currency: zapRecipient.currency,
                amount: remitAmount,
                recipient: zapRecipient.recipient,
                // Set: the Nuri Remit relay pays ZapRemit after settlement
                // and refunds here if the payout fails (#2058).
                refundLightningAddress: (await ownRemitRefundTargets()).lightningAddress,
              });
              invoice = zap.invoice;
              payBy = zap.payBy;
            }
            // The service's price is the invoice itself; it states no separate fee.
            created = {
              invoice,
              receiverName,
              payBy,
            };
            // The invoice's own figure, never the corridor's `amountSats`: what
            // leaves the wallet is what is written inside the invoice.
            const mintedSats = decodeBolt11Facts(created.invoice).amountSats;
            const mintRefusal = checkRemitInvoice({
              invoiceSats: mintedSats,
              acceptedSats: mintedSats,
              maxSpendableSats,
              minSats: lightningSendLimits.minSats,
              maxSats: lightningSendLimits.maxSats,
              fundingSatsFor: maxFundAmountSats,
            });
            if (mintRefusal) throw new Error(describeRemitRefusal(mintRefusal));
            // Refused before the price is shown, not after the passkey: the
            // lockup this invoice needs would leave change the server refuses.
            const mintChangeMax = changeRefusalMaxFor(maxFundAmountSats(mintedSats));
            if (mintChangeMax !== null) {
              throw new Error(
                t("screen.BitcoinSendScreen.maxAvailableLabel", {
                  amount: groupCount(mintChangeMax),
                }),
              );
            }
            // A price hold shorter than the payment takes cannot be paid in
            // time: say so instead of showing a price every press replaces.
            if (remitPayWindowTooShort(created.payBy ?? null)) {
              throw new Error(t("screen.BitcoinSendScreen.errorRemitRateUnavailable"));
            }
            setRemitPendingInvoice({
              invoice: created.invoice,
              sats: mintedSats,
              payBy: created.payBy,
            });
            setSubmittedAmountLocked(false);
            setInputMode("sats");
            setSatsDigits(String(mintedSats));
            setInfoMessage(
              t("screen.BitcoinSendScreen.remitConfirmTo", { name: created.receiverName }),
            );
            return;
          }
          // Second press: pay the invoice already shown, at the price it was
          // shown at. Re-minting would fetch a new one at a new price.
          if (pending.swap) {
            // The accepted swap into the order's exact USDC. A tracked order:
            // its own pill and rows carry it from here, like any swap.
            if (maxSpendableSats !== null && pending.sats > maxSpendableSats) {
              throw new Error(t("screen.BitcoinSendScreen.errorExceedsBalance"));
            }
            const owner = await getEthereumAddress();
            if (!owner) throw new Error(t("screen.BitcoinSendScreen.errorSendFailed"));
            if (arkadeLightningSendActiveRef.current) {
              // Not this run's attempt: leave its refs and busy state alone.
              ownsSendAttempt = false;
              lightningAttemptStartedMeanwhile();
              setBusy(false);
              return;
            }
            whenLive(handOffToPill);
            ownsSendAttempt = true;
            // A refused commit (an expired option, a moved price) drops the
            // shown quote, so Try again quotes afresh instead of resubmitting it.
            const { orderId } = await executeV2BtcToStable({
              rail: "BTC_ARKADE",
              toStable: "USDC_BASE",
              sats: pending.sats,
              optionId: pending.swap.optionId,
              ...(pending.swap.quoteId ? { quoteId: pending.swap.quoteId } : {}),
              quotedReceiveStable: Number(pending.swap.settleExact),
              expectedUsdc: pending.swap.expectedUsdc,
              owner,
              settleTarget: pending.swap.payTo,
              destination: "external",
              settleExact: pending.swap.settleExact,
            }).catch((err) => {
              setRemitPendingInvoice(null);
              throw err;
            });
            await whenPaidOrCap(orderId);
            movePillRef.current?.handedOff();
            movePillRef.current = null;
            setBusy(false);
            await closeAndNotifyRefresh();
            return;
          }
          const payRefusal = checkRemitInvoice({
            invoiceSats: pending.sats,
            acceptedSats: pending.sats,
            maxSpendableSats,
            minSats: lightningSendLimits.minSats,
            maxSats: lightningSendLimits.maxSats,
            fundingSatsFor: maxFundAmountSats,
          });
          if (payRefusal) throw new Error(describeRemitRefusal(payRefusal));
          remitInvoice = pending.invoice;
          remitPayBy = pending.payBy ?? null;
        }
        // The invoice the review was priced on, while it is still that
        // recipient and amount and has a minute left; else a fresh one.
        const quoted = addressQuoteRef.current;
        const reviewedInvoice =
          quoted &&
          quoted.recipient === lightningRequest &&
          quoted.sats === currentSats &&
          decodeBolt11Facts(quoted.invoice).expiresAt - Date.now() / 1000 > 60
            ? quoted.invoice
            : null;
        const target: BitcoinSendTarget = isArk
          ? { kind: "ark_send", address: addr, amountSats: currentSats }
          : remitInvoice
            ? { kind: "bolt11", invoice: remitInvoice, payBy: remitPayBy }
            : isBolt11
              ? { kind: "bolt11", invoice: lightningRequest }
              : isLnurl
                ? {
                    kind: "lnurl",
                    lnurl: lightningRequest,
                    amountSats: currentSats,
                    ...(reviewedInvoice ? { invoice: reviewedInvoice } : {}),
                  }
                : {
                    kind: "bitcoin_onchain",
                    address: addr,
                    amountSats: currentSats,
                    // The exit may take no more than the review showed.
                    maxDebitSats: spendRoute.exitSpend ? spendForAmount(currentSats) : null,
                  };
        // An unresolved direct send is a wallet-wide uncertainty. Check before
        // starting a new pill or balance hold; the boundary callback re-checks
        // immediately before wallet.send for race safety.
        if (target.kind === "ark_send") await assertDirectArkadeSendCanStart();
        // An earlier tap on this sheet is still paying over Lightning (#2004).
        // Its pill, pending row and event refs are shared with this run, so
        // this tap must leave before it replaces or resets any of them: the
        // running attempt keeps its approval, pill and pending status.
        const lightningSendKey =
          target.kind === "bolt11"
            ? `bolt11:${target.invoice}`
            : target.kind === "lnurl"
              ? `lnurl:${target.lnurl}:${target.amountSats}`
              : null;
        if (arkadeLightningSendActiveRef.current) {
          ownsSendAttempt = false;
          if (lightningSendKey && arkadeLightningSendKeyRef.current === lightningSendKey) {
            log(
              `🔐 STEP Arkade_v4=1 step=wallet_send_already_in_progress status=deferred why=earlier_attempt_running src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
            );
            await closeAndNotifyRefresh();
            return;
          }
          // A different payment while the earlier one still runs: nothing is
          // dispatched, and the sheet says why instead of closing silently.
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_other_payment_running status=refused why=earlier_attempt_running src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
          );
          failSend(t("screen.BitcoinSendScreen.errorLightningSendStillRunning"));
          setBusy(false);
          return;
        }
        // Money is about to move: the pill takes over from the sheet.
        whenLive(handOffToPill);
        ownsSendAttempt = true;
        arkadeLightningSendActiveRef.current = lightningSendKey !== null;
        arkadeLightningSendKeyRef.current = lightningSendKey;
        arkadeSendAttemptIdRef.current += 1;
        arkadePendingIdRef.current = null;
        arkadeLocalPendingIdRef.current = null;
        arkadeSubmittedTxidRef.current = null;
        arkadeSubmittedClosedRef.current = false;
        log(
          `🔐 STEP Arkade_v4=1 step=wallet_send_dispatch kind=${target.kind} sats=${currentSats} src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
        );
        if (!arkadeLightningSendActiveRef.current) {
          // Deduct what is leaving before dispatch. A lightning send only knows
          // its final amount once authenticated, so that path arms its own hold.
          // An exit debits its fees with the amount (spendForAmount states them).
          const holdSats =
            target.kind === "bitcoin_onchain"
              ? spendForAmount(currentSats)
              : currentSats + estimatedFeeSats;
          whenLive(() =>
            bitcoinBalanceStore.holdArkadeOutgoingBalance(
              "send_dispatch",
              holdSats,
              // The bitcoin_onchain target below is a collaborative exit: its
              // change only settles a round later, so it keeps the long anchor.
              // Every other target on this branch settles with the send itself.
              target.kind === "bitcoin_onchain" ? undefined : OUTGOING_ARKADE_SEND_HOLD_TTL_MS,
            ),
          );
        }
        const result =
          target.kind === "ark_send"
            ? await sendDirectArkadeWithReconciliation({
                address: target.address,
                amountSats: target.amountSats,
              })
            : await sendBitcoin(target);
        if (arkadeSubmittedClosedRef.current) {
          const pendingId = arkadePendingIdRef.current;
          const localPendingId = arkadeLocalPendingIdRef.current;
          const submittedTxid = arkadeSubmittedTxidRef.current;
          await removeArkadePending(localPendingId, pendingId, submittedTxid);
          bitcoinBalanceStore.clearArkadeOutgoingBalanceHold("lightning_send_success");
          // A Lightning payment is final when it resolves.
          movePillRef.current?.settleByRows(null);
          movePillRef.current = null;
          try {
            EventBus.emit("bitcoin:refresh");
            EventBus.emit("bitcoin:syncWallet");
          } catch {}
          // The screen closed at the passkey approval; the payment has now
          // succeeded. Its "Save as contact" attempt is reported here, once,
          // marked so the host saves without touching whatever is open now.
          const lateReport = closedSendSuccess(result, saveToken);
          if (lateReport) {
            try {
              onSendSuccess?.(lateReport);
            } catch {}
          }
        } else {
          bitcoinBalanceStore.clearArkadeOutgoingBalanceHold("send_success");
          // The board's spinner row: sats are on their way and neither balance
          // nor history shows them yet. Only the lightning path recorded one, so
          // an ark send and a collaborative exit left the user with no sign that
          // anything had happened. Cleared by the reconciler once the send shows
          // up in the transaction list (or confirms on-chain). Direct Arkade
          // success already atomically replaced its boundary placeholder.
          if (result.txid && result.kind !== "ark_send") {
            void PendingBitcoinSendsStore.add({
              txid: result.txid,
              amountSats: currentSats,
              toAddress: addr,
              // This branch is the arkade corridor — the on-chain rail returned
              // above — so the sats leave the arkade balance even when the
              // recipient is an on-chain address.
              source: "arkade",
            }).catch(() => {});
          }
          // sendBitcoin emits bitcoin:refresh + bitcoin:syncWallet on success;
          // closeAndNotifyRefresh re-emits + closes. Double emit is harmless
          // because each listener is idempotent.
          movePillRef.current?.settleByRows(result.txid || null);
          movePillRef.current = null;
          await closeAndNotifyRefresh();
          scheduleSendSuccess(result.txid || result.paymentHash || result.kind, saveToken);
        }
      } catch (e: any) {
        // Refs, pill and balance hold belong to whichever run claimed them: a
        // run that failed before its own claim leaves another attempt's alone.
        const pendingId = ownsSendAttempt ? arkadePendingIdRef.current : null;
        const localPendingId = ownsSendAttempt ? arkadeLocalPendingIdRef.current : null;
        const submittedTxid = ownsSendAttempt ? arkadeSubmittedTxidRef.current : null;
        const closedAfterSubmitted = ownsSendAttempt && arkadeSubmittedClosedRef.current;
        const directArkadeReconciliationRequired = isDirectArkadeSendReconciliationRequiredError(e);
        // The same invoice is already being paid by an earlier tap or the
        // tracker (#2004): that attempt owns the order, its approval, its pill,
        // its balance hold and any pending row its events created here. This
        // one sent nothing, so it is not a failure: no Try again, no support
        // report, nothing reverted. Drop this attempt's pill and close the
        // sheet so the running payment's own status is what the user sees.
        if (isArkadeLightningPaymentInProgressError(e)) {
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_already_in_progress status=deferred src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
          );
          takeBackFromPill();
          setSubmittedAmountLocked(false);
          await closeAndNotifyRefresh();
          return;
        }
        // Signed and gone: the pill states the failure. Refused before that:
        // the sheet comes back with its figures and says why.
        if ((closedAfterSubmitted || directArkadeReconciliationRequired) && !quietStop(e)) {
          movePillRef.current?.fail(e);
          movePillRef.current = null;
        } else if (ownsSendAttempt) {
          takeBackFromPill();
        }
        // Once direct wallet.send may have started, the durable local row and
        // outgoing hold are the only safe truth. Never turn an ambiguous spend
        // back into available balance or a retryable form.
        if (!directArkadeReconciliationRequired && ownsSendAttempt) {
          // A prepared send that was never confirmed held nothing.
          if (live) bitcoinBalanceStore.revertArkadeOutgoingBalance("send_error");
          if (localPendingId || pendingId || submittedTxid) {
            await removeArkadePending(localPendingId, pendingId, submittedTxid);
          }
        }
        if (directArkadeReconciliationRequired || localPendingId || pendingId || submittedTxid) {
          try {
            EventBus.emit("bitcoin:refresh");
            EventBus.emit("bitcoin:syncWallet");
          } catch {}
        }
        setSubmittedAmountLocked(false);
        // A bolt11 amount is protocol-fixed: offering the user a smaller
        // maximum cannot make that invoice payable.
        if (isArkadeMaxSendAmountError(e) && amountEditable && !isBolt11) {
          const maxAmountSats = Math.max(0, Math.trunc(Number(e.maxAmountSats || 0)));
          if (maxAmountSats > 0) {
            setInputMode("sats");
            setSatsDigits(String(maxAmountSats));
            setErrorMessage(null);
            setInfoMessage(t("screen.BitcoinSendScreen.infoMaxAmountEntered"));
            return;
          }
        }
        // The Ark server only settles VTXOs that are close enough to expiry, so
        // a just-received balance cannot exit onchain yet. Name the wait instead
        // of surfacing the server's raw rejection.
        if (isArkadeVtxoTooFreshError(e)) {
          failSend(formatOnchainTooFreshMessage(Number(e.availableAtMs || 0)));
          return;
        }
        // The exit's fees or the coins changed since the review: nothing left
        // the wallet. Read the cost again so the review shows the new total.
        if (isArkadeExitRepricedError(e)) {
          setExitCostKey((key) => key + 1);
          failSend(t("screen.BitcoinSendScreen.errorPriceChanged"));
          return;
        }
        // A second tap on an invoice an earlier tap already funded: that
        // payment runs on, so this one is not a fault and opens no support chat.
        if (isLightningPaymentAlreadyStartedError(e)) {
          failSend(
            t(
              e.completed
                ? "screen.BitcoinSendScreen.lightningAlreadyPaid"
                : "screen.BitcoinSendScreen.lightningAlreadyPaying",
            ),
          );
          return;
        }
        // A link that is no Lightning payment link is the user's input, not a
        // fault: say so, and open no support chat about it.
        if (isLnurlNotPaymentLinkError(e)) {
          failSend(t("screen.BitcoinSendScreen.errorNotLightningLink"));
          return;
        }
        // Diagnostic: dump the raw error in every shape we can extract so
        // we can identify which layer threw it (SDK, http, identity, etc.).
        try {
          const name = e?.name ?? "(no name)";
          const message = e instanceof Error ? e.message : String(e);
          const code = (e?.code ?? e?.cause?.code ?? "(no code)") as unknown;
          const status = (e?.status ?? e?.cause?.status ?? "(no status)") as unknown;
          const cause = e?.cause ? (e.cause.message ?? String(e.cause)) : "(no cause)";
          let jsonDump = "";
          try {
            jsonDump = JSON.stringify(e, Object.getOwnPropertyNames(e || {}));
          } catch {
            jsonDump = "(unserializable)";
          }
          const stack = e?.stack
            ? String(e.stack).split("\n").slice(0, 6).join(" | ")
            : "(no stack)";
          console.log("[BitcoinSendScreen] arkade send threw", {
            name,
            code,
            status,
            cause,
            message,
            stack,
            jsonDump,
          });
        } catch (logErr) {
          console.log(
            "[BitcoinSendScreen] arkade send threw + diagnostic-log also failed",
            String(logErr),
          );
        }
        log("Send error", e);
        // A dismissed passkey prompt is the user's own decision, not a fault:
        // nothing was sent, nothing is broken, and opening a support chat about
        // it is noise. Reset quietly and let them try again when they mean to.
        if (quietStop(e)) {
          if (!closedAfterSubmitted) setErrorMessage("");
          return;
        }
        // Provider/SDK error text is never put in front of the user. The screen
        // says one generic line; the full error goes to support, which opens the
        // chat with the diagnostic dump attached.
        void reportErrorToSupport({
          error: e,
          userMessage: "I tried to send bitcoin and it did not work.",
        }).catch(() => {});
        // Closed after submit: the modal is gone, so only the support chat remains.
        if (!closedAfterSubmitted) {
          // A lockup the corridor cannot rebuild is refused before the wallet
          // sends, so the sats are still here — and no retry closes the gap that
          // caused it. Both are things "please try again" gets wrong, so that
          // one class says what actually happened.
          failSend(
            isArkadeLightningLockupMismatchError(e)
              ? t("screen.BitcoinSendScreen.errorLightningLockupUnavailable")
              : t("screen.BitcoinSendScreen.errorSendFailed"),
          );
        }
      } finally {
        // A tap that deferred to an earlier running attempt leaves that
        // attempt's refs and busy state alone.
        if (ownsSendAttempt) {
          arkadeLightningSendActiveRef.current = false;
          arkadeLightningSendKeyRef.current = null;
          arkadePendingIdRef.current = null;
          arkadeLocalPendingIdRef.current = null;
          arkadeSubmittedTxidRef.current = null;
          arkadeSubmittedClosedRef.current = false;
          setBusy(false);
        } else if (!arkadeLightningSendActiveRef.current) {
          // Never claimed and nothing else running: just release the sheet.
          setBusy(false);
        }
      }
      return;
    };
    return run();
  }, [
    saveContact?.token,
    onSendSuccess,
    currentSats,
    estimatedFeeSats,
    exceedsBalance,
    exceedsBalanceMaxSats,
    changeRefusalMaxFor,
    maxSpendableSats,
    arkadeDebitBudgetSats,
    balanceSats,
    isRecipientBitcoinAddress,
    onchainMinSats,
    bitcoinAddressMinSats,
    arkMinSats,
    lnurlMaxSats,
    lightningSendLimits.maxSats,
    spendForAmount,
    spendRoute.exitSpend,
    // The shilling figure the invoice is minted for. Without it here, confirm
    // would close over the amount as it stood when the recipient was entered.
    remitAmount,
    remitName,
    zapBandLabel,
    abroadDestination,
    remitPendingInvoice,
    setInfoMessage,
    describeRemitRefusal,
    effectiveSendSource,
    amountEditable,
    toAddress,
    lockSubmittedAmount,
    setInputMode,
    setSatsDigits,
    closeAndNotifyRefresh,
    removeArkadePending,
    scheduleSendSuccess,
    handOffToPill,
    takeBackFromPill,
    failSend,
  ]);

  // When the send modal is closed, reset the form state so each open starts fresh.
  useEffect(() => {
    if (!visible) {
      console.log("[BitcoinSendScreen] modal closed, resetting form state");
      setToAddress("");
      setSatsDigits("");
      setFiatDigits("");
      setErrorMessage(null);
      setInfoMessage(null);
      setLocalAmountLocked(false);
      setSubmittedAmountLocked(false);
      setSendFailed(false);
      setOverBalanceUnlock(false);
      setRecipientConfirmed(false);
      setRecipientFocused(false);
      setRemitDigits("");
      setRemitQuoting(false);
      setRemitQuoteFailed(false);
      setRemitPendingInvoice(null);
      setRemitName("");
      setRemitNameFocused(false);
      setZapTerms(null);
      setAbroadDestination(null);
      setAbroadOpen(false);
    }
  }, [visible, setSatsDigits, setFiatDigits]);

  // The shilling amount belongs to the phone number it was typed against.
  // Leaving it in place when the recipient changes carried one recipient's
  // figure onto the next, and the sats it had already priced with it. The
  // same holds across countries and methods: a TZS figure is not a KES one.
  useEffect(() => {
    setRemitDigits("");
    setRemitPendingInvoice(null);
    setRemitQuoting(false);
    setRemitQuoteFailed(false);
    setZapTerms(null);
  }, [remitRailKey]);

  // The name belongs to the Kenyan number it was typed for.
  useEffect(() => {
    setRemitName("");
  }, [kePhone]);

  // A shilling figure is not a sats figure, and only the corridor knows the rate
  // it will actually mint at. The quote is debounced against the typing and its
  // answer is written into the sats field, which is what the balance check, the
  // corridor limits and the CTA all read — so the phone rail is priced by the
  // same machinery as every other Lightning send rather than beside it.
  //
  // This figure is what the screen SHOWS. What gets paid is the amount inside
  // the invoice minted at confirm, which is re-checked against the balance there.
  useEffect(() => {
    if (!visible || !isRecipientRemitPhone) return;
    // A new shilling figure invalidates an invoice minted for the previous one —
    // and the line naming its payee and fee with it. Left up, that text reads as
    // though it priced the amount now on screen.
    setRemitPendingInvoice(null);
    setInfoMessage(null);
    if (remitAmount <= 0) {
      setSatsDigits("");
      setRemitQuoting(false);
      setRemitQuoteFailed(false);
      return;
    }
    // The fiat half of the toggle is EUR/USD against the BTC price; a shilling
    // amount is neither, so the entry stays on the sats half and the toggle is
    // closed while this rail is selected.
    setInputMode("sats");
    let cancelled = false;
    setRemitQuoting(true);
    setRemitQuoteFailed(false);
    const handle = setTimeout(async () => {
      try {
        let sats: number;
        if (zapProvider === "tz") {
          // Tanzanian orders: the service's own price for the amount; the
          // order's invoice (or the swap quote, for a bank) states the real one.
          const method = [TZ_MOBILE, ...TZ_METHODS].find((m) => m.code === zapMethod);
          if (method) setZapTerms({ btcRate: 0, min: method.min, max: method.max });
          sats = (await quoteTzPayout(remitAmount)).sats;
          if (cancelled) return;
        } else {
          if (!zapCountry || !zapMethod) return;
          // ZapRemit has no quote without a recipient, so the shown figure
          // comes from its reference rate; the invoice states the real price.
          const terms = await getZapRemitTerms(zapCountry, zapMethod, remitCurrency);
          if (cancelled) return;
          setZapTerms(terms);
          sats = localToSats(remitAmount, terms.btcRate);
        }
        if (cancelled) return;
        setSatsDigits(String(Math.max(0, Math.floor(sats))));
        setRemitQuoteFailed(false);
      } catch {
        if (cancelled) return;
        // No rate, no amount: leaving the previous quote on screen would price
        // this shilling figure at the rate of the last one.
        setSatsDigits("");
        setRemitQuoteFailed(true);
      } finally {
        if (!cancelled) setRemitQuoting(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [
    visible,
    isRecipientRemitPhone,
    zapProvider,
    zapCountry,
    zapMethod,
    remitCurrency,
    remitAmount,
    setSatsDigits,
    setInputMode,
  ]);

  // Preview approval removed; approval starts immediately after building
  // The recipient field is free text, so a typed or pasted invoice reaches here
  // as readily as a scanned one. Both flags are the single choke point for the
  // rest of this screen — the label, the LNURL pay-request fetch, the minimum
  // and the confirm gate all hang off them.
  const recipientFieldLabel = isRecipientBolt11
    ? t("screen.BitcoinSendScreen.lightningInvoiceRecipientLabel")
    : isRecipientLnurl
      ? t("screen.BitcoinSendScreen.lnurlRecipientLabel")
      : isRecipientRemitPhone
        ? t(
            remitCountry === "KE"
              ? "screen.BitcoinSendScreen.phoneRecipientLabelKenya"
              : "screen.BitcoinSendScreen.phoneRecipientLabel",
          )
        : t("screen.BitcoinSendScreen.recipientLabel");
  const isBelowArkadeOnchainMinimum =
    isRecipientBitcoinAddress &&
    !isRecipientBolt11 &&
    !isRecipientLnurl &&
    currentSats > 0 &&
    currentSats < bitcoinAddressMinSats;
  const isBelowArkSendMinimum = isRecipientArk && isBelowVtxoMinimum(currentSats, arkMinSats);

  // Pull the LNURL pay request when the recipient is a lightning address /
  // LNURL, then enforce max(LNURL min, our floor) and pre-fill the amount to
  // that minimum so the user starts above the limit.
  useEffect(() => {
    // Cleared for EVERY recipient change, not only when the recipient stops
    // being an LNURL: replacing one Lightning address with another left the
    // previous provider's band in force through the debounce and the request,
    // so confirm could refuse a valid amount or admit one the new provider had
    // already declared too large.
    setLnurlMinSats(null);
    setLnurlMaxSats(null);
    setLinkUnpayable(false);
    if (!visible || !isRecipientLnurl) {
      return;
    }
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const params = await resolveLnurlPayRequest(normalizedRecipient);
        if (cancelled) return;
        const min = Math.max(
          Math.ceil(params.minSendableMsats / 1000),
          BITCOIN_LNURL_MIN_SEND_SATS,
        );
        setLnurlMinSats(min);
        const max = Math.floor(params.maxSendableMsats / 1000);
        setLnurlMaxSats(Number.isFinite(max) && max > 0 ? max : null);
        if (amountEditable) {
          // Only seed an amount the user has not chosen. A slow endpoint can
          // answer after they have typed, and replacing 2 000 with the
          // provider's 500 just before confirm pays a number they never
          // entered. A figure already above the minimum stands.
          // What the user has actually entered, in whichever field is active:
          // in fiat mode the sats field is empty even when they have typed an
          // amount, and reading it alone replaced their figure with the
          // provider's minimum when a slow endpoint answered.
          const enteredSats = currentSatsRef.current;
          if (!Number.isFinite(enteredSats) || enteredSats < min) {
            setInputMode("sats");
            setSatsDigits(String(min));
          }
        }
      } catch (err) {
        log("[BitcoinSendScreen] LNURL pay request resolution failed", err);
        if (!cancelled) {
          setLinkUnpayable(isLnurlNotPaymentLinkError(err));
          setLnurlMinSats(BITCOIN_LNURL_MIN_SEND_SATS);
          // The resolution failed, so this recipient has stated no ceiling of
          // its own. Carrying the previous one over would hold a new recipient
          // to a limit that was never theirs.
          setLnurlMaxSats(null);
        }
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [visible, isRecipientLnurl, normalizedRecipient, amountEditable, setInputMode, setSatsDigits]);

  // A bolt11 invoice states its own amount, and that amount is what gets paid.
  // Without this the keypad keeps showing the zero the user never typed while
  // confirm pays the invoice — two different numbers on one screen, the larger
  // of which is invisible.
  useEffect(() => {
    if (!visible) return;
    if (!isRecipientBolt11) {
      // Replacing an invoice with an ark or on-chain recipient must give the
      // keypad back: the lock belonged to that invoice's amount, and leaving it
      // on strands the user on a figure they cannot edit for a target that
      // never stated one.
      if (invoiceLockedAmountRef.current) {
        invoiceLockedAmountRef.current = false;
        setLocalAmountLocked(false);
      }
      // The refusal belonged to that invoice too. Carrying it into the next
      // recipient leaves confirm disabled for the rest of the session with
      // nothing on screen explaining why.
      setInvoiceUnpayable(false);
      return;
    }
    try {
      const { amountSats, expiresAt } = decodeBolt11Facts(normalizedRecipient);
      // Expired is unpayable, and it has to say so here: the amount decodes
      // fine, so without this the keypad locks, Confirm enables and the user
      // approves a payment that only fails afterwards.
      if (Number.isFinite(expiresAt) && expiresAt > 0 && Date.now() / 1000 >= expiresAt) {
        throw new Error("lightning invoice has expired");
      }
      setInputMode("sats");
      setSatsDigits(String(amountSats));
      setLocalAmountLocked(true);
      invoiceLockedAmountRef.current = true;
      setInvoiceUnpayable(false);
    } catch {
      // An amountless or undecodable invoice has nothing this rail can pay:
      // the corridor is exact-out and quotes against the invoice's own figure.
      // Say so here rather than at confirm, three steps later.
      invoiceLockedAmountRef.current = false;
      setLocalAmountLocked(false);
      setInvoiceUnpayable(true);
    }
  }, [visible, isRecipientBolt11, normalizedRecipient, setInputMode, setSatsDigits]);

  // Both parties state limits and the amount has to satisfy both, so the floor
  // is the higher and the ceiling the lower. One helper decides it for the
  // keypad, the CTA and the confirm path alike — three copies of this rule is
  // three places for them to disagree about what is payable.
  const lightningBounds = resolveLightningBounds({
    corridorMinSats: isRecipientLnurl
      ? Math.max(BITCOIN_LNURL_MIN_SEND_SATS, lightningSendLimits.minSats)
      : lightningSendLimits.minSats,
    corridorMaxSats: lightningSendLimits.maxSats,
    // A BOLT11 states an amount rather than a band, so only an LNURL recipient
    // contributes one.
    providerMinSats: isRecipientLnurl ? lnurlMinSats : null,
    providerMaxSats: isRecipientLnurl ? lnurlMaxSats : null,
  });
  // The phone rail pays over the same Lightning corridor, so the same band
  // governs it. Leaving it out left the min/max guard off the CTA entirely: a
  // below-minimum amount reached minting and came back as a downstream refusal
  // instead of naming the minimum, and an over-maximum one was caught only at
  // confirm.
  // An Arkade-funded send to a Bitcoin address pays a Lightning invoice of the
  // entered figure, so the Lightning ceiling governs it too; its floor is the
  // corridor's (bitcoinAddressMinSats).
  const onLightningBand =
    isRecipientLnurl ||
    isRecipientBolt11 ||
    (isRecipientRemitPhone && !isSwapPayout) ||
    isArkadeToBitcoinAddress;
  const lnurlMinFloorSats = onLightningBand ? lightningBounds.minSats : null;
  const isBelowLnurlMinimum =
    lnurlMinFloorSats != null && currentSats > 0 && currentSats < lnurlMinFloorSats;
  const lightningMaxCeilingSats = lightningBounds.maxSats;
  // A Bitcoin address above the ceiling is paid by a collaborative exit, which
  // the ceiling does not bind.
  const isAboveLightningMaximum =
    onLightningBand && !isArkadeToBitcoinAddress && currentSats > lightningMaxCeilingSats;

  // A locked scanned amount that exceeds spendable funds would strand the
  // user on a disabled confirm with a non-editable field. Release the lock
  // once the loaded balance/fee estimate shows the preset is not payable.
  // Bolt11 stays locked: its amount is protocol-fixed, so editing cannot
  // make the invoice payable.
  useEffect(() => {
    if (!visible || amountEditable || isRecipientBolt11) return;
    if (currentSats > 0 && exceedsBalance) {
      setOverBalanceUnlock(true);
    }
  }, [visible, amountEditable, isRecipientBolt11, currentSats, exceedsBalance]);

  // Over the cap because this rail cannot move the rest yet, not because the
  // wallet is short: the sats are there and spend fine offchain. Say the figure
  // this send may use instead of calling the balance insufficient.
  const overBalanceMessage = useMemo(() => {
    // Below the floor the offboard runs, and it reaches only the settleable
    // part. Name that figure rather than the combined cap, which this send
    // cannot actually use.
    if (exceedsSettleableForOffboard && settleableSats !== null) {
      return t("screen.BitcoinSendScreen.maxAvailableLabel", {
        amount: groupCount(Math.max(0, settleableSats - estimatedFeeSats)),
      });
    }
    if (!exceedsBalance) return null;
    // Name the figure that can go out, not an insufficient balance: the sats
    // are there, but the fee on top or change under the Ark floor leaves less.
    if (exceedsBalanceMaxSats !== null && exceedsBalanceMaxSats > 0) {
      return t("screen.BitcoinSendScreen.maxAvailableLabel", {
        amount: groupCount(exceedsBalanceMaxSats),
      });
    }
    return t("screen.SepaAmountConfirmationModal.insufficientHint");
  }, [
    exceedsBalance,
    exceedsSettleableForOffboard,
    exceedsBalanceMaxSats,
    settleableSats,
    estimatedFeeSats,
  ]);

  const ctaLabel = busy
    ? t("screen.BitcoinSendScreen.ctaPreparing")
    : remitQuoting
      ? t("screen.BitcoinSendScreen.ctaQuoting")
      : remitQuoteFailed
        ? t("screen.BitcoinSendScreen.errorRemitRateUnavailable")
        : // An invoice this rail cannot pay says so on the button. A disabled CTA
          // with no words is the user staring at a screen that will not move.
          invoiceUnpayable || linkUnpayable
          ? t(
              invoiceUnpayable
                ? "screen.BitcoinSendScreen.errorInvoiceAmountMissing"
                : "screen.BitcoinSendScreen.errorNotLightningLink",
            )
          : // More than this send can use: the button says so, like a limit.
            overBalanceMessage
            ? overBalanceMessage
            : zapBandLabel
              ? zapBandLabel
              : isBelowArkadeOnchainMinimum
                ? t("screen.BitcoinSendScreen.minimumSatsLabel", {
                    amount: String(bitcoinAddressMinSats),
                  })
                : isBelowArkSendMinimum && arkMinSats !== null
                  ? t("screen.BitcoinSendScreen.minimumSatsLabel", {
                      amount: String(arkMinSats),
                    })
                  : isBelowLnurlMinimum && lnurlMinFloorSats != null
                    ? t("screen.BitcoinSendScreen.minimumSatsLabel", {
                        amount: String(lnurlMinFloorSats),
                      })
                    : isAboveLightningMaximum
                      ? t("screen.BitcoinSendScreen.maximumSatsLabel", {
                          amount: groupCount(lightningMaxCeilingSats),
                        })
                      : // On the phone rail the first press only fetches the corridor's
                        // real price: the quote under it excludes the corridor fee, so
                        // nothing payable has been named yet. The button says that
                        // rather than offering a "Confirm" for a figure about to change.
                        isRecipientRemitPhone && !remitPendingInvoice && currentSats > 0
                        ? t("screen.BitcoinSendScreen.ctaGetQuote")
                        : currentSats > 0
                          ? t("screen.BitcoinSendScreen.ctaConfirmWithFee", {
                              total: groupCount(currentSats + estimatedFeeSats),
                            })
                          : t("screen.BitcoinSendScreen.ctaConfirm");

  // The phone rail reads the other way round from every other one: the figure
  // the user chose is the shilling amount, and the sats underneath are what the
  // corridor quoted for it.
  const primaryAmount = isRecipientRemitPhone
    ? groupCount(remitAmount)
    : isSatsMode
      ? groupCount(currentSats)
      : fiatDigits || "0";
  const fiatGlyph = fiatCode === "USD" ? "$" : "\u20ac";
  // The glyph before each figure: what was an image beside the number.
  const primaryGlyph = isRecipientRemitPhone ? remitCurrency : isSatsMode ? "\u20bf" : fiatGlyph;
  const secondaryGlyph = isRecipientRemitPhone ? "\u20bf" : isSatsMode ? fiatGlyph : "\u20bf";
  // What a screen reader says after each figure.
  const primaryUnit = isRecipientRemitPhone ? remitCurrency : isSatsMode ? SATS_UNIT : fiatCode;
  const secondaryUnit = isRecipientRemitPhone ? SATS_UNIT : isSatsMode ? fiatCode : SATS_UNIT;

  const recipientLooksValid =
    isRecipientBolt11 ||
    (isRecipientLnurl && !linkUnpayable) ||
    isRecipientBitcoinAddress ||
    isRecipientArk ||
    isRecipientRemitPhone;
  // `lennard` or `lennard.nuri.eth`: a Nuri user, paid at the address the Nuri
  // directory lists for the rail this sheet pays from (on-chain or Arkade).
  // Their `@nuri.com` Lightning address cannot receive yet, so it is never the
  // destination picked here.
  const recipientNuriUsername = recipientLooksValid ? null : toNuriUsername(trimmedToAddress);
  // Kenya pays a named recipient: the recipient stage stays up until a name is in.
  const needsRemitName = kePhone !== null;
  const remitNameMissing = needsRemitName && !remitName.trim();
  // A destination from the abroad sheet is a finished recipient.
  const manualEntryActive =
    !abroadDestination &&
    (presetRecipientEmpty || needsRemitName) &&
    (!recipientConfirmed || recipientFocused || remitNameFocused || remitNameMissing);
  // One suggestion per contact: the destination this wallet pays cheapest.
  const suggestionCost = useMemo(() => bitcoinSendCost(effectiveSendSource), [effectiveSendSource]);
  // A recipient that is a saved contact shows by name (picked, scanned or pasted).
  const savedContacts = useAddressBookContacts(visible);
  const savedRecipient = useMemo(
    () => savedContactFor(savedContacts, trimmedToAddress, acceptsBitcoinSend),
    [savedContacts, trimmedToAddress],
  );
  const recipientPerson =
    person ??
    (savedRecipient && !zapDestination && !isRecipientRemitPhone
      ? { name: savedRecipient.label, nuriUsername: savedRecipient.nuriUsername }
      : recipientNuriUsername && !zapDestination
        ? { name: recipientNuriUsername, nuriUsername: recipientNuriUsername }
        : null);
  // The amount step's top bar: "Send to" over who is paid.
  // An invoice names itself and how long it has left ("Expires in 58 min").
  const invoiceExpires = (() => {
    if (!isRecipientBolt11) return null;
    try {
      const left = invoiceTimeLeft(decodeBolt11Facts(trimmedToAddress).expiresAt, Date.now());
      return left ? t("component.SendToTopbar.expiresIn", { time: left }) : null;
    } catch {
      return null;
    }
  })();
  const sendToHeader = isRecipientBolt11
    ? { title: "invoice" as const, name: null, detail: invoiceExpires }
    : sendHeader({
        person: zapDestination || isRecipientRemitPhone ? null : recipientPerson,
        identifier: zapDestination ? zapDestination.summary : trimmedToAddress || null,
      });
  const ctaDisabled =
    busy ||
    exceedsBalance ||
    exceedsSettleableForOffboard ||
    isBelowArkadeOnchainMinimum ||
    isBelowArkSendMinimum ||
    isBelowLnurlMinimum ||
    isAboveLightningMaximum ||
    invoiceUnpayable ||
    linkUnpayable ||
    zapBandLabel !== null ||
    remitQuoting ||
    remitQuoteFailed ||
    (currentSats <= 0 && !isRecipientBolt11);
  // A send to a person, address or invoice is reviewed on a sheet before it
  // goes. A payout abroad keeps its own quote step (the corridor's price).
  const reviewable = !manualEntryActive && !sendFailed && !isRecipientRemitPhone && !zapDestination;
  // What leaves and what arrives: the onchain fee on top, a corridor's price
  // (a Lightning invoice, Lightning to a Bitcoin address) as quoted while the
  // user reviews, nothing on the way Ark to Ark ("No fee"); a fee not known
  // here (a Lightning address) gets no row at all.
  const fiatTail = (sats: number) =>
    fiatPerBtc && fiatPerBtc > 0
      ? formatFiat((sats / 1e8) * fiatPerBtc, fiatCode, { style: "glyph" })
      : undefined;
  const invoiceCost =
    isRecipientBolt11 && lightningCost?.invoice === normalizedRecipient
      ? lightningCost
      : isRecipientLnurl &&
          addressQuote?.recipient === normalizedRecipient &&
          addressQuote.sats === currentSats
        ? addressQuote
        : null;
  // Review on a Lightning address: fetch its invoice for this amount and the
  // price of paying it, with the button pending meanwhile. A fetch that fails
  // still opens the review, without the two figures; Send then asks again.
  const openReview = () => {
    if (!isRecipientLnurl || effectiveSendSource === "onchain") {
      setReviewOpen(true);
      return;
    }
    const recipient = normalizedRecipient;
    const sats = currentSats;
    const run = ++pricingRunRef.current;
    setPricing(true);
    void (async () => {
      let quote: typeof addressQuote = null;
      try {
        const params = await resolveLnurlPayRequest(recipient);
        const invoice = await requestLnurlInvoice(params.callback, sats);
        const cost =
          decodeBolt11Facts(invoice).amountSats === sats
            ? await prefetchArkadeLightningQuote(invoice)
            : null;
        if (cost) quote = { recipient, sats, invoice, ...cost };
      } catch {}
      // Closed, or the amount or recipient edited meanwhile: not this review.
      if (pricingRunRef.current !== run) return;
      setPricing(false);
      if (currentSatsRef.current !== sats || toAddressRef.current.trim() !== trimmedToAddress)
        return;
      setAddressQuote(quote);
      setReviewOpen(true);
    })();
  };
  const overScanner = reviewOverScanner && !pageUp;
  const needsPage =
    reviewOverScanner &&
    !pageUp &&
    !busy &&
    (sendFailed || !!errorMessage || invoiceUnpayable || (currentSats > 0 && ctaDisabled));
  useEffect(() => {
    if (!visible || !needsPage) return;
    setPageUp(true);
    setReviewOpen(false);
    onLeaveScanner?.();
  }, [visible, needsPage, onLeaveScanner]);
  const reviewShown =
    visible &&
    reviewable &&
    (overScanner
      ? currentSats > 0 && !needsPage && pricedInvoice === normalizedRecipient
      : reviewOpen);
  const handleConfirmRef = useRef(handleConfirm);
  handleConfirmRef.current = handleConfirm;
  const prepared = usePreparedReview({
    active: reviewShown && !ctaDisabled && !sendFailed,
    subject: `${normalizedRecipient}|${currentSats}|${effectiveSendSource}`,
    start: (consent) => {
      preparedConsentRef.current = consent;
      return handleConfirmRef.current();
    },
    // Over the scanner there is no amount screen under the review to step back to.
    onGiveUp: () => (overScanner ? (onReviewDismiss ?? onClose)() : setReviewOpen(false)),
  });
  const addressCost =
    isArkadeToBitcoinAddress &&
    corridorCost?.address === trimmedToAddress &&
    corridorCost.sats === currentSats
      ? corridorCost
      : null;
  // Above the Lightning ceiling the address is paid by exit: what leaves is the
  // amount plus the operator's exit fees, and the address gets the amount.
  const exitDebit =
    isArkadeToBitcoinAddress && currentSats > lightningSendLimits.maxSats && spendRoute.exitSpend
      ? spendRoute.exitSpend(currentSats)
      : null;
  const sentSats = invoiceCost
    ? invoiceCost.paySats
    : addressCost
      ? addressCost.sendSats
      : (exitDebit ?? currentSats + estimatedFeeSats);
  reviewedDebitRef.current = isArkadeToBitcoinAddress ? sentSats : null;
  const gotSats = invoiceCost
    ? invoiceCost.receiveSats
    : addressCost
      ? addressCost.receiveSats
      : exitDebit !== null || estimatedFeeSats > 0
        ? currentSats
        : null;
  const review: ReviewInput = {
    to: isRecipientBolt11
      ? {
          kind: "invoice",
          invoice: shortIdentifier(trimmedToAddress),
          ...(invoiceExpires ? { expires: invoiceExpires } : {}),
        }
      : {
          kind: "person",
          name: sendToHeader.name,
          detail: sendToHeader.detail,
          // The address itself, unless a handle or a payout summary names it.
          address:
            zapDestination || isRecipientRemitPhone || sendToHeader.detail?.startsWith("@")
              ? null
              : trimmedToAddress || null,
        },
    send: { text: satsFigure(sentSats), suffix: fiatTail(sentSats) },
    receive:
      gotSats !== null && gotSats !== sentSats
        ? { text: satsFigure(gotSats), suffix: fiatTail(gotSats) }
        : gotSats !== null || (effectiveSendSource === "arkade" && isRecipientArk)
          ? "same"
          : null,
  };
  const closeButton = (
    <IconButton
      icon="cross"
      variant="soft"
      accessibilityLabel={t("common.close")}
      onPress={() => void closeAndNotifyRefresh()}
    />
  );
  const backButton = onBack ? (
    <IconButton
      icon="chevron-left"
      variant="soft"
      accessibilityLabel={t("common.back")}
      onPress={onBack}
    />
  ) : null;
  const headerTitle =
    availableSatsDisplay == null
      ? t("screen.BitcoinSendScreen.headline")
      : t("screen.BitcoinSendScreen.headlineWithBalance", {
          amount: groupCount(availableSatsDisplay),
        });
  const handleRecipientNext = async () => {
    try {
      recipientFieldRef.current?.blur();
    } catch {}
    try {
      Keyboard.dismiss();
    } catch {}
    if (recipientNuriUsername) {
      const submitted = trimmedToAddress;
      const ticket = usernameLookupGate.current.begin(submitted);
      const stillCurrent = () => usernameLookupGate.current.isCurrent(ticket, toAddressRef.current);
      setResolvingUsername(true);
      setErrorMessage(null);
      try {
        const destination = nuriUsernameDestination(
          await resolvePayRecipient(recipientNuriUsername),
          sendSource,
        );
        // The user replaced the name (or closed the sheet) while this ran:
        // this answer is for a recipient that is no longer on screen.
        if (!stillCurrent()) return;
        if (!destination) {
          setErrorMessage(t("screen.BitcoinSendScreen.errorUsernameNotFound"));
          return;
        }
        nuriRecipientRef.current = { username: recipientNuriUsername, address: destination };
        setToAddress(destination);
      } catch {
        // An outage is not an unknown user: say we could not check.
        if (stillCurrent()) {
          setErrorMessage(t("screen.BitcoinSendScreen.errorUsernameLookupFailed"));
        }
        return;
      } finally {
        if (stillCurrent()) setResolvingUsername(false);
      }
    }
    setRecipientConfirmed(true);
  };

  return (
    <>
      <DsSheetHost
        visible={visible && !overScanner}
        onClose={() => void closeAndNotifyRefresh()}
        mode="full"
        onOpenComplete={() => {
          if (presetRecipientEmpty) recipientFieldRef.current?.focus();
        }}
      >
        {manualEntryActive && presetRecipientEmpty ? (
          <Header safeAreaTop chrome="canvas">
            <Topbar surface="transparent" layout="fluid">
              <TopbarTitle>{headerTitle}</TopbarTitle>
              <TopbarTrailing>{closeButton}</TopbarTrailing>
            </Topbar>
          </Header>
        ) : (
          <SendToTopbar
            header={sendToHeader}
            leading={backButton}
            trailing={backButton ? null : closeButton}
          />
        )}

        <Scroll ref={keypadFit.scrollRef} onLayout={keypadFit.onViewportLayout}>
          <View
            onLayout={keypadFit.onContentLayout}
            direction="column"
            align="stretch"
            justify="between"
            gap={manualEntryActive ? "sm" : "lg"}
            paddingX="lg"
            {...(manualEntryActive ? { paddingTop: "lg" as const } : {})}
            paddingBottom={keypadFit.compact ? "sm" : "lg"}
            fill="grow"
          >
            <View direction="column" align="stretch" justify="start" gap="sm">
              {/* A recipient given on the way in (a Kenyan number that still needs
                  its name) is named in the top bar, not in a field. */}
              {manualEntryActive && presetRecipientEmpty ? (
                <TextField
                  ref={recipientFieldRef}
                  value={toAddress}
                  onChangeText={setToAddress}
                  autoCapitalize="none"
                  disabled={busy}
                  onFocus={() => setRecipientFocused(true)}
                  onBlur={() => setRecipientFocused(false)}
                  accessibilityLabel={recipientFieldLabel}
                >
                  <TextFieldButton
                    accessibilityLabel={t("common.paste")}
                    onPress={() => void handlePasteRecipient()}
                  >
                    {t("common.paste")}
                  </TextFieldButton>
                </TextField>
              ) : null}
              {manualEntryActive && needsRemitName ? (
                <TextField
                  value={remitName}
                  onChangeText={(name) => {
                    setRemitName(name);
                    // An invoice minted for one name is not one for the next.
                    setRemitPendingInvoice(null);
                    setInfoMessage(null);
                  }}
                  placeholder={t("screen.BitcoinSendScreen.remitNameLabel")}
                  autoCapitalize="words"
                  disabled={busy}
                  onFocus={() => setRemitNameFocused(true)}
                  onBlur={() => setRemitNameFocused(false)}
                  accessibilityLabel={t("screen.BitcoinSendScreen.remitNameLabel")}
                />
              ) : null}
              {/* Every payable contact while the field is empty, then the ones matching what is typed. */}
              <AddressBookSuggestions
                active={visible && manualEntryActive && presetRecipientEmpty}
                query={toAddress}
                accepts={acceptsPayableBitcoin}
                cost={suggestionCost}
                payUsername
                onPick={({ destination, username }) => {
                  // A Nuri contact: their username, looked up on Next.
                  setToAddress(username ? `@${username}` : destination.raw);
                  setErrorMessage(null);
                }}
              />
              {manualEntryActive && !trimmedToAddress ? (
                <Button
                  size="lg"
                  variant="soft"
                  disabled={busy}
                  onPress={() => {
                    try {
                      recipientFieldRef.current?.blur();
                      Keyboard.dismiss();
                    } catch {}
                    setAbroadOpen(true);
                  }}
                >
                  <ButtonText>{t("screen.BitcoinSendScreen.ctaPayAbroad")}</ButtonText>
                </Button>
              ) : null}
            </View>

            {manualEntryActive ? (
              <View direction="column" align="stretch" justify="start" gap="sm" fill="grow">
                {errorMessage || linkUnpayable ? (
                  <Text size="md" emphasis align="center">
                    {errorMessage || t("screen.BitcoinSendScreen.errorNotLightningLink")}
                  </Text>
                ) : null}
              </View>
            ) : (
              <>
                {/* The figure, the other unit and which balance pays (operation.html 4). */}
                <SendAmountHero
                  onSpare={keypadFit.onSpare}
                  figure={`${primaryGlyph} ${primaryAmount}`}
                  figureA11y={`${primaryAmount} ${primaryUnit}`}
                  toggle={{
                    label: `${secondaryGlyph} ${secondaryAmount}`,
                    a11y: `${secondaryAmount} ${secondaryUnit}, ${t("common.swapCurrency")}`,
                    onPress: toggleInputMode,
                    // A BOLT11's amount is protocol-fixed and lives in the sats
                    // field alone. Switching to fiat left the screen and the CTA
                    // reading zero while the service still paid the invoice's
                    // real amount: two numbers on one screen, the true one
                    // invisible. Nothing to switch between, so nothing to press.
                    // A failed send holds its amount and reason until Try again.
                    disabled: invoiceLockedAmountRef.current || isRecipientRemitPhone || sendFailed,
                  }}
                  from={
                    <SendFromRow
                      options={balanceOptions}
                      current={effectiveSendSource}
                      fallback={{
                        label: t(
                          effectiveSendSource === "onchain"
                            ? "screen.HomeScreen.railBitcoin"
                            : "screen.HomeScreen.railBitcoinLightning",
                        ),
                        image: BTC_LOGO,
                      }}
                      disabled={busy || sendFailed}
                      onPick={onPickBalance}
                    />
                  }
                  message={
                    errorMessage
                      ? { text: errorMessage, tone: "alert" }
                      : infoMessage
                        ? { text: infoMessage, tone: "info" }
                        : null
                  }
                />

                {amountEditable ? (
                  <AmountKeypad
                    compact={keypadFit.compact}
                    onLayout={keypadFit.onKeypadLayout}
                    onDigit={handleDigit}
                    onDecimal={isSatsMode ? undefined : handleDecimal}
                    onDelete={handleDelete}
                  />
                ) : null}
              </>
            )}
          </View>
        </Scroll>

        <AppFooter>
          {manualEntryActive ? (
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              onPress={() => void handleRecipientNext()}
              disabled={
                busy ||
                resolvingUsername ||
                remitNameMissing ||
                (!recipientLooksValid && !recipientNuriUsername)
              }
            >
              <ButtonText>{t("screen.BitcoinSendScreen.ctaNext")}</ButtonText>
            </Button>
          ) : sendFailed ? (
            // A failed send offers only the two ways forward: leave, or go back
            // to the form and try again. Nothing on the screen stays editable.
            <View direction="row" distribute="even" gap="sm">
              <Button
                size="lg"
                variant="soft"
                onPress={() => void closeAndNotifyRefresh()}
                accessibilityLabel={t("common.close")}
              >
                <ButtonText>{t("common.close")}</ButtonText>
              </Button>
              <Button
                size="lg"
                variant="solid"
                accent="lilac"
                disabled={busy}
                onPress={clearSendFailure}
                accessibilityLabel={t("common.tryAgain")}
              >
                <ButtonText>{t("common.tryAgain")}</ButtonText>
              </Button>
            </View>
          ) : (
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              onPress={reviewable ? openReview : handleConfirm}
              disabled={ctaDisabled || pricing}
            >
              {pricing ? <ButtonIcon name="spinner" /> : null}
              <ButtonText>
                {pricing
                  ? t("screen.MoveSheet.findingRoute")
                  : reviewable && !ctaDisabled
                    ? t("component.SendReviewSheet.review")
                    : ctaLabel}
              </ButtonText>
            </Button>
          )}
        </AppFooter>
      </DsSheetHost>
      <SendReviewSheet
        visible={reviewShown}
        // Over the scanner the review is the whole screen: closing it goes back to the camera.
        onClose={overScanner ? () => (onReviewDismiss ?? onClose)() : () => setReviewOpen(false)}
        review={review}
        busy={ctaDisabled && !busy}
        pending={busy || prepared.confirmed}
        preparing={prepared.preparing}
        consent={prepared.consent}
        consentState={prepared.state}
        // The payment is prepared and waits for exactly this tap.
        onConfirm={() => prepared.consent?.confirm()}
      />
      <PayoutAbroadSheet
        visible={visible && abroadOpen}
        payWith="bitcoin"
        onClose={() => setAbroadOpen(false)}
        onDone={(destination) => {
          setAbroadDestination(destination);
          setAbroadOpen(false);
          setToAddress("");
          setRemitName("");
          setRecipientConfirmed(true);
          setErrorMessage(null);
          setInfoMessage(null);
        }}
      />
    </>
  );
}
