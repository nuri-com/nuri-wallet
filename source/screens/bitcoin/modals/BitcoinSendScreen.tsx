// @screen bitcoin.send
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Platform } from "react-native";
import * as Clipboard from "expo-clipboard";

import {
  Alert,
  AlertButton,
  AlertIcon,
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
import {
  btcSpotPriceService,
  isQuoteUsable,
  QUOTE_PRICE_TTL_MS,
} from "../../../services/pricing/BtcSpotPriceService";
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
import {
  haveSameArkServer,
  isArkAddress,
  isValidBitcoinAddressMainnet,
} from "../../../lib/bitcoin/address";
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
import {
  getArkadeWalletSummary,
  getArkadeWalletSummarySnapshot,
  getLastGoodArkadeWalletSummarySnapshot,
} from "../../../services/arkade/ArkadeWalletService";
import {
  getArkadeArkSendMinimumSats,
  readSendChangeCoins,
  getArkadeOnchainSendMinimumSats,
} from "../../../services/arkade/ArkadeSendService";
import { planSendChangeSplit } from "../../../services/arkade/internal/sendChangeSplit";
import { isBelowVtxoMinimum } from "../../../services/arkade/internal/sendMinimums";
import { t } from "../../../lib/i18n";
import { maxAmountForSpend } from "../../../lib/bitcoin/maxAmountForSpend";
import { type SendSpendRoute, acceptedMaxSats, sendSpendSats } from "../../../lib/send/sendSpend";
import { lightningTopUpFor } from "../../../lib/send/lightningTopUp";
import { useArkadeExitCost } from "../../../services/arkade/arkadeExitCost";
import {
  exitMaxSats,
  exitSpendSats,
  isArkadeExitRepricedError,
} from "../../../services/arkade/internal/exitCost";
import { useCurrencyToggle, useKeypadEntry } from "../../../lib/useCurrencyToggle";
import { useLiveBtcPrice } from "../../../lib/bitcoin/useLiveBtcPrice";
import {
  type BoundQuote,
  bindQuote,
  boundQuoteIsFresh,
  quoteIsFresh,
} from "../../../lib/bitcoin/quoteFreshness";
import { satsFromAmountEntry } from "../../../lib/bitcoin/convert";
import { sanitizeDigits, sanitizeFiatDigits } from "../../../lib/sanitizeDigits";
import { useHomeCurrency } from "../../../lib/currency/useHomeCurrency";
import { decodeBolt11Facts, isBolt11Invoice } from "../../../lib/bitcoin/lightning";
import { resolveLightningBounds } from "../../../lib/bitcoin/lightningLimits";
import { paymentTimingStart } from "../../../lib/paymentTiming";
import { type ReviewConsent, isReviewConsentExpired } from "../../../services/auth/reviewConsent";
import { usePreparedReview } from "../../../components/send/usePreparedReview";

/** The longest a review over the scanner waits for the invoice's price before it shows without it. */
const PRICE_WAIT_CAP_MS = 4000;
import { type MovePill, startMovePill } from "../../../services/wallet/CardTransferPill";
import {
  isLnurlNotPaymentLinkError,
  isLnurlPaymentInput,
  normalizeLightningInput,
  lnurlOffersArkadeRail,
  lnurlPayBoundsSats,
  requestLnurlInvoiceDetails,
  resolveLnurlArkadeDestination,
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

const subscribeBitcoinBalance = (onChange: () => void) =>
  bitcoinBalanceStore.subscribe(() => onChange());
const readLightningHeldSats = () =>
  bitcoinBalanceStore.getSnapshot().bitcoinBalance.byChannel.arkade;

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
  lightningTopUpSources,
  onMoveToLightning,
}: Props) {
  // The solver's live limits (lightningLimits.ts); a re-render follows a change.
  // There is no fallback: once the server has answered without a send range,
  // Lightning send is unavailable. Before its first answer nothing is gated
  // here, and the send service reads the limits itself before it quotes.
  const lightningLimits = useArkadeLightningLimits(visible);
  const lightningSendLimits = lightningLimits.send;
  const lightningSendUnavailable = lightningLimits.loaded && !lightningSendLimits;
  const lightningSendMinSats = lightningSendLimits?.minSats ?? 0;
  const lightningSendMaxSats = lightningSendLimits?.maxSats ?? Number.POSITIVE_INFINITY;
  // Above that ceiling an Arkade payment to a Bitcoin address leaves by a
  // collaborative exit; what it costs, from the operator's live fees.
  // Bumped when an exit is refused as repriced, so the review shows the new cost.
  const [exitCostKey, setExitCostKey] = useState(0);
  const exitCost = useArkadeExitCost(visible, exitCostKey);
  // The corridor's floor, read live: it follows the BTC price.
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
    arkAddress?: string;
  } | null>(null);
  // An Arkade LNURL can pay the receiver's Ark address directly. Until the
  // pay request answers, the Lightning rail stays the default.
  const [lnurlPaysAsArk, setLnurlPaysAsArk] = useState(false);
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
  // The rate behind the typed fiat amount, with the moment it was OBSERVED.
  // The observation travels with the price: the price service hands out a
  // cached observation when it still has one, and a quote that is already old
  // must not look fresh to the screen that reads it (#2329).
  const [quote, setQuote] = useState<{ price: number; observedAt: number } | null>(null);
  const fiatPerBtc = quote?.price ?? null;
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
  // Which wallet actually pays. A Lightning target has no on-chain rail, so it
  // moves the whole screen — balance, minimum, hold — onto arkade even when the
  // user opened this from the on-chain row.
  const recipientIsLightning = useMemo(() => {
    const normalized = normalizeLightningInput(toAddress.trim());
    if (isBolt11Invoice(normalized)) return true;
    return isLnurlPaymentInput(normalized) && !isNuriLightningAddress(normalized);
  }, [toAddress]);
  const effectiveSendSource: "arkade" | "onchain" = recipientIsLightning ? "arkade" : sendSource;
  // A bolt11 with no amount, or one this screen cannot decode: recognised as an
  // invoice, but not payable on a corridor that quotes against its figure.
  const [invoiceUnpayable, setInvoiceUnpayable] = useState(false);
  // A link that answered as no Lightning payment link (a bank or shop payment
  // QR is a web link too): nothing there to pay.
  const [linkUnpayable, setLinkUnpayable] = useState(false);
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
  // The running Lightning attempt passed its passkey (or was submitted):
  // money may be moving, so its outcome belongs to the pill.
  const arkadeAuthenticatedRef = useRef(false);
  // That attempt already closed the sheet: it closes once (#2008).
  const arkadeSheetClosedRef = useRef(false);
  // Invoices this sheet paid: never prepared or paid again (#2008).
  const paidLightningKeysRef = useRef(new Set<string>());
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
    // The wallet's history lists the send (#2192).
    try {
      EventBus.emit("transactions:refresh");
    } catch {}
    try {
      onClose();
    } catch {}
  }, [onClose]);
  // Closes the sheet for the running Lightning attempt, once. False when it
  // was already closed.
  const closeLightningSheetOnce = useCallback(() => {
    if (arkadeSheetClosedRef.current) return false;
    arkadeSheetClosedRef.current = true;
    void closeAndNotifyRefresh();
    return true;
  }, [closeAndNotifyRefresh]);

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
      if (arkadeAuthenticatedRef.current || arkadePendingIdRef.current) return;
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
      arkadeAuthenticatedRef.current = true;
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
      const shouldClose = !arkadeAuthenticatedRef.current;
      arkadePendingIdRef.current = txid;
      arkadeSubmittedTxidRef.current = txid;
      arkadeAuthenticatedRef.current = true;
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
        // Submitted without a passkey step first: nothing else closes it.
        if (shouldClose && closeLightningSheetOnce()) return;
        try {
          EventBus.emit("bitcoin:refresh");
          EventBus.emit("bitcoin:syncWallet");
          EventBus.emit("transactions:refresh");
        } catch {}
      })();
    },
    [closeLightningSheetOnce, removeArkadePending, toAddress],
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
  // A scanned or handed-over `name@nuri.com` is a Nuri user: it is swapped for
  // the address the directory lists for this sheet's rail, as a typed username
  // is on Next. (Their Lightning address does receive, through the Arkade
  // solver; the directory address is simply the rail this sheet pays.)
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
  // After the user went to move sats to Bitcoin Lightning for an invoice, the
  // balance is read again whenever the Lightning figure changes, so the
  // invoice becomes payable here once they arrived (#1709).
  const [fundingAsked, setFundingAsked] = useState(false);
  const lightningHeldSats = useSyncExternalStore(subscribeBitcoinBalance, readLightningHeldSats);
  const balanceReadKey = fundingAsked ? lightningHeldSats : 0;
  useEffect(() => {
    if (!visible) setFundingAsked(false);
  }, [visible]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: balanceReadKey re-reads after a move to Lightning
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
  }, [visible, effectiveSendSource, balanceReadKey]);

  // The fiat side is typed and shown in the display currency, so its price is
  // read in that same currency — typed euros divide by a euro price, typed
  // dollars by a dollar price. A switch drops the old price first: a figure in
  // one currency must never be divided by a rate in the other.
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    setQuote(null);
    void (async () => {
      try {
        const snap = await btcSpotPriceService.getFresh(fiatCode, QUOTE_PRICE_TTL_MS);
        if (!mounted) return;
        if (isQuoteUsable(snap, QUOTE_PRICE_TTL_MS)) {
          setQuote({ price: snap.price as number, observedAt: snap.updatedAt });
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
  // `name@nuri.com` is a Nuri user, paid at their Arkade address, Ark to Ark,
  // so it never selects the LN rail. Their Lightning address does receive
  // (through the Arkade solver), but the direct Ark send is cheaper.
  const isRecipientLnurl =
    isLnurlPaymentInput(normalizedRecipient) && !isNuriLightningAddress(normalizedRecipient);
  const isRecipientBitcoinAddress = isValidBitcoinAddressMainnet(trimmedToAddress);
  const isRecipientArk = isArkAddress(trimmedToAddress);
  // Arkade to a Bitcoin address is a plain collaborative exit (offboard) for
  // every amount (swapkit #467), so the operator's offboard floor is the minimum.
  const isArkadeToBitcoinAddress =
    isRecipientBitcoinAddress &&
    !isRecipientBolt11 &&
    !isRecipientLnurl &&
    effectiveSendSource !== "onchain";
  const bitcoinAddressMinSats = onchainMinSats;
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

  // What caps the send. A Bitcoin address paid from Arkade is a collaborative
  // exit, which spends every spendable coin (the operator charges a fresh coin
  // an input fee instead of refusing it), so the exit's own maximum states it;
  // the onchain wallet is capped by its own spendable coins.
  const maxSpendableSats = useMemo(() => {
    if (!isRecipientBitcoinAddress || effectiveSendSource !== "onchain") {
      if (balanceSats === null) return null;
      return Math.max(0, balanceSats - estimatedFeeSats);
    }
    if (settleableSats === null) return null;
    return Math.max(0, settleableSats - estimatedFeeSats);
  }, [
    balanceSats,
    settleableSats,
    isRecipientBitcoinAddress,
    effectiveSendSource,
    estimatedFeeSats,
  ]);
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
  // What the wallet actually has to cover. A Lightning target funds a lockup
  // carrying the invoice's sats PLUS the corridor's spread, so comparing the
  // invoice amount alone left an amount near the full balance enabled: it
  // created the order and then failed the service's own funding check.
  // A Bitcoin address paid from Arkade leaves by a collaborative exit, which
  // costs the operator's exit fees on top.
  const spendRoute = useMemo<SendSpendRoute>(
    () => ({
      lightning: isRecipientBolt11 || (isRecipientLnurl && !lnurlPaysAsArk),
      arkadeToBitcoinAddress: isArkadeToBitcoinAddress,
      exitSpend:
        isArkadeToBitcoinAddress && exitCost
          ? (sats: number) => exitSpendSats(sats, trimmedToAddress, exitCost)
          : null,
      exitMaxSats:
        isArkadeToBitcoinAddress && exitCost ? exitMaxSats(trimmedToAddress, exitCost) : null,
    }),
    [
      isRecipientBolt11,
      isRecipientLnurl,
      lnurlPaysAsArk,
      isArkadeToBitcoinAddress,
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
  // It is the largest amount the gate below accepts, read off the same coins
  // and change rule: an exact spend of every coin counts, so one 40,000-sat
  // coin states 39,880 over Lightning, not the 39,551 the floor alone leaves.
  const availableSatsDisplay = useMemo(() => {
    if (maxSpendableSats === null) return null;
    const changeRuleApplies = effectiveSendSource !== "onchain" && !isRecipientBitcoinAddress;
    return acceptedMaxSats({
      budgetSats: maxSpendableSats,
      route: spendRoute,
      reserveSats: arkadeChangeReserveSats,
      coins: changeRuleApplies ? arkadeSendCoins : null,
    });
  }, [
    maxSpendableSats,
    arkadeChangeReserveSats,
    spendRoute,
    effectiveSendSource,
    isRecipientBitcoinAddress,
    arkadeSendCoins,
  ]);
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
  // The onchain wallet's Bitcoin send can only spend its own spendable coins:
  // named separately so the screen states that limit. An Arkade exit spends
  // fresh coins too (charged, not refused), so the exit cost decides there.
  const exceedsSettleableForOffboard = useMemo(() => {
    if (!isRecipientBitcoinAddress || effectiveSendSource !== "onchain") return false;
    if (settleableSats == null) return false;
    return spendSats > Math.max(0, settleableSats - estimatedFeeSats);
  }, [isRecipientBitcoinAddress, effectiveSendSource, settleableSats, spendSats, estimatedFeeSats]);
  // An exit is never prepared or confirmed before its cost is known: the review
  // states the debit and the exit is bound to exactly that (maxDebitSats).
  const exitCostPending = isArkadeToBitcoinAddress && exitCost === null;
  const exitDebitCeiling = useCallback(
    (sats: number): number => {
      if (!spendRoute.exitSpend) throw new Error(t("screen.BitcoinSendScreen.ctaPreparing"));
      return spendForAmount(sats);
    },
    [spendRoute.exitSpend, spendForAmount],
  );
  // The two amount rows flip together: number and the same currency image used
  // on the home cards. Text codes beside the number are redundant here.
  const secondaryAmount = useMemo(
    () => bitcoinSecondaryAmount(isSatsMode, currentSats, fiatPerBtc),
    [isSatsMode, currentSats, fiatPerBtc],
  );

  useLiveBtcPrice(
    visible,
    fiatCode,
    satsDigits,
    fiatDigits,
    (price: number, observedAt: number) => {
      setQuote({ price, observedAt });
    },
  );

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
    isModeA: isSatsMode,
    digitsA: satsDigits,
    digitsB: fiatDigits,
    onChangeA: handleSatsChange,
    onChangeB: handleFiatChange,
  });

  // `prepared`: the review runs this while it is read (see usePreparedReview).
  // The send goes up to its passkey, or with none up to its broadcast, and
  // waits there for the review's tap. Until that tap nothing shows: no pill,
  // no held balance, no pending button.
  const preparedConsentRef = useRef<ReviewConsent | null>(null);
  // The quote a prepared payment is bound to. Its amount was decided by that
  // quote: when the quote is past its bound the amount may not be confirmed,
  // even though the review was opened while the quote was still fresh
  // (#2329). A bound of null is an amount that came from sats, not from a
  // price: nothing expires it.
  const preparedQuoteRef = useRef<BoundQuote | null>(null);
  // The quote behind a prepared amount expired while the review was read: the
  // amount is priced again, the review states the new sats and asks for a new
  // confirmation.
  const refreshQuote = useCallback(() => {
    setErrorMessage(null);
    setInfoMessage(t("screen.BitcoinSendScreen.errorPriceChanged"));
    void (async () => {
      try {
        const snap = await btcSpotPriceService.getFresh(fiatCode, QUOTE_PRICE_TTL_MS);
        if (isQuoteUsable(snap, QUOTE_PRICE_TTL_MS)) {
          setQuote({ price: snap.price as number, observedAt: snap.updatedAt });
        } else {
          setQuote(null);
        }
      } catch {
        setQuote(null);
      }
    })();
  }, [fiatCode]);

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
      // A fiat amount is converted with the rate that was on screen. If that
      // rate is older than the quote bound, the sats it produced are not
      // trustworthy, so the send waits for a fresh quote instead of moving a
      // stale amount (#2329). Sats entry is unaffected.
      if (!isSatsMode && quote !== null) {
        const observedAt = quote.observedAt;
        if (!quoteIsFresh(observedAt)) {
          log(
            `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=stale_fiat_rate age_ms=${Date.now() - observedAt} expected_next=fresh_quote_then_confirm src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
          );
          setInfoMessage(t("screen.BitcoinSendScreen.infoFiatPriceUnavailable"));
          setQuote(null);
          void (async () => {
            try {
              const snap = await btcSpotPriceService.getFresh(fiatCode, QUOTE_PRICE_TTL_MS);
              if (isQuoteUsable(snap, QUOTE_PRICE_TTL_MS)) {
                setQuote({ price: snap.price as number, observedAt: snap.updatedAt });
              }
            } catch {}
          })();
          return;
        }
      }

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
      // An invoice this sheet already paid is never paid again, whether a
      // prepared review or a tap asks (#2008): say so, no support report.
      if (isBolt11 && paidLightningKeysRef.current.has(`bolt11:${lightningRequest}`)) {
        log(
          "🔐 STEP Arkade_v4=1 step=wallet_send_already_paid status=refused why=invoice_paid_on_this_sheet src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm",
        );
        failSend(t("screen.BitcoinSendScreen.lightningAlreadyPaid"));
        return;
      }
      // An earlier tap on this sheet is still paying over Lightning (#2004) and
      // owns the shared pill and send refs. No other target may start before it
      // ends: every branch below hands off to the pill or resets those refs.
      // A repeat of the same payment closes quietly, anything else says why.
      if (arkadeLightningSendActiveRef.current) {
        const requestedKey = isBolt11
          ? `bolt11:${lightningRequest}`
          : isLnurl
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
      log(
        `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_pressed status=start sats=${currentSats} target=${isArk ? "ark_send" : isBolt11 ? "bolt11" : isLnurl ? "lnurl" : addr ? "bitcoin_onchain" : "missing"} amount_source=${isBolt11 ? "bolt11_invoice" : "ui_amount"} expected_next=validate_send_target src=screens/bitcoin/modals/BitcoinSendScreen.tsx#handleConfirm`,
      );
      if (!addr) {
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
      if ((isArk || lnurlPaysAsArk) && isBelowVtxoMinimum(currentSats, arkMinSats)) {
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
      // A Bitcoin address is paid by a collaborative exit, which this ceiling
      // does not bind.
      if ((isBolt11 || (isLnurl && !lnurlPaysAsArk)) && lightningSendUnavailable) {
        setErrorMessage(t("screen.BitcoinSendScreen.errorLightningUnavailable"));
        return;
      }
      if (isBolt11 || (isLnurl && !lnurlPaysAsArk)) {
        const ceiling = Math.min(
          isLnurl ? (lnurlMaxSats ?? lightningSendMaxSats) : lightningSendMaxSats,
          lightningSendMaxSats,
        );
        if (currentSats > ceiling) {
          setErrorMessage(
            t("screen.BitcoinSendScreen.maximumSatsLabel", { amount: groupCount(ceiling) }),
          );
          return;
        }
      }
      // A Bitcoin address is paid by the offboard, which cannot spend fresh
      // vtxos. Refuse here rather than after the passkey prompt.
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
      if (!isArk && !isBolt11 && !isLnurl && !isValidBitcoinAddressMainnet(addr)) {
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
      // Set only once this run claims the shared pill and event refs (right at
      // its handOffToPill). A run that returns earlier never owned them and
      // must not reset the newer attempt's refs (#2004).
      let ownsSendAttempt = false;
      // How far this attempt got, for the support report only (#2119): a bare
      // storage or SDK error says nothing about whether money was moving.
      let sendStage = "prepare";
      try {
        if (!prepared) setBusy(true);
        setErrorMessage(null);
        setInfoMessage(null);
        lockSubmittedAmount(currentSats);
        // The invoice the review was priced on, while it is still that
        // recipient and amount and has a minute left; else a fresh one.
        const quoted = addressQuoteRef.current;
        const reviewedInvoice =
          quoted &&
          quoted.recipient === lightningRequest &&
          quoted.sats === currentSats &&
          quoted.invoice &&
          decodeBolt11Facts(quoted.invoice).expiresAt - Date.now() / 1000 > 60
            ? quoted.invoice
            : null;
        const reviewedArkAddress =
          quoted &&
          quoted.recipient === lightningRequest &&
          quoted.sats === currentSats &&
          quoted.arkAddress
            ? quoted.arkAddress
            : null;
        const target: BitcoinSendTarget = isArk
          ? { kind: "ark_send", address: addr, amountSats: currentSats }
          : reviewedArkAddress
            ? { kind: "ark_send", address: reviewedArkAddress, amountSats: currentSats }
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
                  // The exit may take no more than the review showed; it is
                  // never sent unpriced (the CTA waits for the exit cost).
                  maxDebitSats: exitDebitCeiling(currentSats),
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
        arkadeAuthenticatedRef.current = false;
        arkadeSheetClosedRef.current = false;
        sendStage = `dispatch kind=${target.kind}`;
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
        sendStage = `after_send kind=${target.kind}`;
        if (target.kind === "bolt11" && lightningSendKey) {
          paidLightningKeysRef.current.add(lightningSendKey);
        }
        if (arkadeAuthenticatedRef.current) {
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
            EventBus.emit("transactions:refresh");
          } catch {}
          // The review kept its pending button through the passkey and the
          // send; the payment has now succeeded, so it closes, once (#2008).
          if (closeLightningSheetOnce()) {
            scheduleSendSuccess(result.txid || result.paymentHash || result.kind, saveToken);
          } else {
            // Closed already when it was submitted. Its "Save as contact"
            // attempt is reported here, once, marked so the host saves without
            // touching whatever is open now.
            const lateReport = closedSendSuccess(result, saveToken);
            if (lateReport) {
              try {
                onSendSuccess?.(lateReport);
              } catch {}
            }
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
              // An exit is done when its onchain transaction confirms (#2124).
              ...(result.kind === "bitcoin_onchain" ? { settlesOnchain: true } : {}),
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
        const closedAfterSubmitted = ownsSendAttempt && arkadeAuthenticatedRef.current;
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
            EventBus.emit("transactions:refresh");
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
          if (e.completed && isBolt11)
            paidLightningKeysRef.current.add(`bolt11:${lightningRequest}`);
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
          // closedAfterSubmitted is also set once the passkey is done, before
          // the wallet submits: only a submitted txid means money moved.
          detail: `bitcoin_send stage=${sendStage} authenticated=${closedAfterSubmitted ? 1 : 0} submitted=${submittedTxid ? 1 : 0}`,
        }).catch(() => {});
        // Past the passkey: the pill states the failure and the support chat
        // opens, so the sheet closes instead of offering the payment again.
        if (closedAfterSubmitted) {
          closeLightningSheetOnce();
        } else {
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
          arkadeAuthenticatedRef.current = false;
          arkadeSheetClosedRef.current = false;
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
    balanceSats,
    isRecipientBitcoinAddress,
    onchainMinSats,
    bitcoinAddressMinSats,
    arkMinSats,
    lnurlMaxSats,
    lnurlPaysAsArk,
    lightningSendMaxSats,
    lightningSendUnavailable,
    spendForAmount,
    spendRoute.exitSpend,
    exitDebitCeiling,
    setInfoMessage,
    effectiveSendSource,
    quote,
    amountEditable,
    toAddress,
    lockSubmittedAmount,
    setInputMode,
    setSatsDigits,
    closeAndNotifyRefresh,
    closeLightningSheetOnce,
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
    }
  }, [visible, setSatsDigits, setFiatDigits]);

  // Preview approval removed; approval starts immediately after building
  // The recipient field is free text, so a typed or pasted invoice reaches here
  // as readily as a scanned one. Both flags are the single choke point for the
  // rest of this screen — the label, the LNURL pay-request fetch, the minimum
  // and the confirm gate all hang off them.
  const recipientFieldLabel = isRecipientBolt11
    ? t("screen.BitcoinSendScreen.lightningInvoiceRecipientLabel")
    : isRecipientLnurl
      ? t("screen.BitcoinSendScreen.lnurlRecipientLabel")
      : t("screen.BitcoinSendScreen.recipientLabel");
  const isBelowArkadeOnchainMinimum =
    isRecipientBitcoinAddress &&
    !isRecipientBolt11 &&
    !isRecipientLnurl &&
    currentSats > 0 &&
    currentSats < bitcoinAddressMinSats;
  const isBelowArkSendMinimum =
    (isRecipientArk || lnurlPaysAsArk) && isBelowVtxoMinimum(currentSats, arkMinSats);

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
    setLnurlPaysAsArk(false);
    if (!visible || !isRecipientLnurl) {
      return;
    }
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const params = await resolveLnurlPayRequest(normalizedRecipient);
        if (cancelled) return;
        const paysAsArk = lnurlOffersArkadeRail(params);
        setLnurlPaysAsArk(paysAsArk);
        const bounds = lnurlPayBoundsSats(params);
        const min = paysAsArk
          ? bounds.minSats
          : Math.max(bounds.minSats, BITCOIN_LNURL_MIN_SEND_SATS);
        setLnurlMinSats(min);
        const max = bounds.maxSats;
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
          setLnurlPaysAsArk(false);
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
    corridorMinSats:
      isRecipientLnurl && !lnurlPaysAsArk
        ? Math.max(BITCOIN_LNURL_MIN_SEND_SATS, lightningSendMinSats)
        : lightningSendMinSats,
    corridorMaxSats: lightningSendMaxSats,
    // A BOLT11 states an amount rather than a band, so only an LNURL recipient
    // contributes one. An Arkade-rail LNURL is an Ark send, not a Lightning one.
    providerMinSats: isRecipientLnurl && !lnurlPaysAsArk ? lnurlMinSats : null,
    providerMaxSats: isRecipientLnurl && !lnurlPaysAsArk ? lnurlMaxSats : null,
  });
  const onLightningBand = isRecipientBolt11 || (isRecipientLnurl && !lnurlPaysAsArk);
  const lnurlMinFloorSats = onLightningBand ? lightningBounds.minSats : null;
  const isBelowLnurlMinimum =
    lnurlMinFloorSats != null && currentSats > 0 && currentSats < lnurlMinFloorSats;
  const lightningMaxCeilingSats = lightningBounds.maxSats;
  const isAboveLightningMaximum = onLightningBand && currentSats > lightningMaxCeilingSats;
  const isLightningUnavailable = onLightningBand && lightningSendUnavailable;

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

  // A fixed invoice over what Bitcoin Lightning can pay, while another balance
  // can cover the difference: offer to move it there with the Move screen.
  // The invoice is not changed and not paid afterwards; it stays open here.
  const lightningTopUp =
    onMoveToLightning &&
    lightningTopUpSources &&
    isRecipientBolt11 &&
    localAmountLocked &&
    exceedsBalance &&
    !isAboveLightningMaximum &&
    !isLightningUnavailable &&
    !invoiceUnpayable &&
    !sendFailed &&
    !busy
      ? lightningTopUpFor({
          invoiceSats: currentSats,
          lightningMaxSats: availableSatsDisplay,
          lightningBalanceSats: maxSpendableSats,
          reserveSats: arkadeChangeReserveSats,
          sources: lightningTopUpSources,
        })
      : null;

  const ctaLabel =
    busy || exitCostPending
      ? t("screen.BitcoinSendScreen.ctaPreparing")
      : // An invoice this rail cannot pay says so on the button. A disabled CTA
        // with no words is the user staring at a screen that will not move.
        invoiceUnpayable || linkUnpayable
        ? t(
            invoiceUnpayable
              ? "screen.BitcoinSendScreen.errorInvoiceAmountMissing"
              : "screen.BitcoinSendScreen.errorNotLightningLink",
          )
        : isLightningUnavailable
          ? t("screen.BitcoinSendScreen.errorLightningUnavailable")
          : // More than this send can use: the button says so, like a limit.
            overBalanceMessage
            ? overBalanceMessage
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
                    : currentSats > 0
                      ? t("screen.BitcoinSendScreen.ctaConfirmWithFee", {
                          total: groupCount(currentSats + estimatedFeeSats),
                        })
                      : t("screen.BitcoinSendScreen.ctaConfirm");

  const primaryAmount = isSatsMode ? groupCount(currentSats) : fiatDigits || "0";
  const fiatGlyph = fiatCode === "USD" ? "$" : "\u20ac";
  // The glyph before each figure: what was an image beside the number.
  const primaryGlyph = isSatsMode ? "\u20bf" : fiatGlyph;
  const secondaryGlyph = isSatsMode ? fiatGlyph : "\u20bf";
  // What a screen reader says after each figure.
  const primaryUnit = isSatsMode ? SATS_UNIT : fiatCode;
  const secondaryUnit = isSatsMode ? fiatCode : SATS_UNIT;

  const recipientLooksValid =
    isRecipientBolt11 ||
    (isRecipientLnurl && !linkUnpayable) ||
    isRecipientBitcoinAddress ||
    isRecipientArk;
  // `lennard` or `lennard.nuri.eth`: a Nuri user, paid at the address the Nuri
  // directory lists for the rail this sheet pays from (on-chain or Arkade).
  // Their `@nuri.com` Lightning address receives too (through the Arkade
  // solver), but the directory address is the one picked here.
  const recipientNuriUsername = recipientLooksValid ? null : toNuriUsername(trimmedToAddress);
  const manualEntryActive = presetRecipientEmpty && (!recipientConfirmed || recipientFocused);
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
    (savedRecipient
      ? { name: savedRecipient.label, nuriUsername: savedRecipient.nuriUsername }
      : recipientNuriUsername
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
        person: recipientPerson,
        identifier: trimmedToAddress || null,
      });
  const ctaDisabled =
    busy ||
    exitCostPending ||
    exceedsBalance ||
    exceedsSettleableForOffboard ||
    isBelowArkadeOnchainMinimum ||
    isBelowArkSendMinimum ||
    isBelowLnurlMinimum ||
    isAboveLightningMaximum ||
    isLightningUnavailable ||
    invoiceUnpayable ||
    linkUnpayable ||
    (currentSats <= 0 && !isRecipientBolt11);
  // A send to a person, address or invoice is reviewed on a sheet before it goes.
  const reviewable = !manualEntryActive && !sendFailed;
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
        if (lnurlOffersArkadeRail(params)) {
          const destination = await resolveLnurlArkadeDestination(recipient, sats);
          const ownAddress =
            getArkadeWalletSummarySnapshot()?.arkAddress ||
            getLastGoodArkadeWalletSummarySnapshot()?.arkAddress ||
            "";
          if (destination && ownAddress && haveSameArkServer(destination.address, ownAddress)) {
            quote = {
              recipient,
              sats,
              invoice: "",
              paySats: sats,
              receiveSats: sats,
              arkAddress: destination.address,
            };
          }
        }
        if (!quote) {
          const issued = await requestLnurlInvoiceDetails(params.callback, sats);
          const cost =
            decodeBolt11Facts(issued.invoice).amountSats === sats
              ? await prefetchArkadeLightningQuote(issued.invoice)
              : null;
          if (cost) quote = { recipient, sats, invoice: issued.invoice, ...cost };
        }
      } catch {}
      // Closed, or the amount or recipient edited meanwhile: not this review.
      if (pricingRunRef.current !== run) return;
      setPricing(false);
      if (currentSatsRef.current !== sats || toAddressRef.current.trim() !== trimmedToAddress)
        return;
      setAddressQuote(quote);
      if (quote?.arkAddress) {
        setLnurlPaysAsArk(true);
      } else {
        // The Arkade rail was advertised but this amount could not take it.
        // Price and bound the payment as Lightning again.
        setLnurlPaysAsArk(false);
        try {
          const params = await resolveLnurlPayRequest(recipient);
          const min = Math.max(
            Math.ceil(params.minSendableMsats / 1000),
            BITCOIN_LNURL_MIN_SEND_SATS,
          );
          setLnurlMinSats(min);
          const max = Math.floor(params.maxSendableMsats / 1000);
          setLnurlMaxSats(Number.isFinite(max) && max > 0 ? max : null);
        } catch {}
      }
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
    shown: reviewShown,
    // The quote the amount came from is part of what is reviewed: a new
    // observation prepares the payment again, so a preparation is never bound
    // to a quote the screen has already replaced. Sats typed directly have no
    // quote and are left alone.
    subject: `${normalizedRecipient}|${currentSats}|${effectiveSendSource}|${
      isSatsMode ? "" : (quote?.observedAt ?? "")
    }`,
    start: (consent) => {
      preparedConsentRef.current = consent;
      // Bind this preparation to the quote its amount was decided by.
      preparedQuoteRef.current = bindQuote(isSatsMode ? null : (quote?.observedAt ?? null));
      return handleConfirmRef.current();
    },
    // The tap is refused when the quote behind the prepared amount expired
    // while the review was read: the amount is priced again and confirmed
    // again, instead of being sent with a stale price.
    canConfirm: () => {
      const bound = preparedQuoteRef.current;
      if (boundQuoteIsFresh(bound)) return true;
      log(
        `🔐 STEP Arkade_v4=1 step=wallet_send_confirm_blocked status=blocked why=stale_fiat_rate age_ms=${Date.now() - (bound?.observedAt ?? 0)} expected_next=fresh_quote_then_confirm src=screens/bitcoin/modals/BitcoinSendScreen.tsx#canConfirm`,
      );
      refreshQuote();
      return false;
    },
    // Over the scanner there is no amount screen under the review to step back to.
    onGiveUp: () => (overScanner ? (onReviewDismiss ?? onClose)() : setReviewOpen(false)),
  });
  // A Bitcoin address is paid by exit: what leaves is the amount plus the
  // operator's exit fees, and the address gets the amount.
  const exitDebit =
    isArkadeToBitcoinAddress && spendRoute.exitSpend ? spendRoute.exitSpend(currentSats) : null;
  const sentSats = invoiceCost
    ? invoiceCost.paySats
    : (exitDebit ?? currentSats + estimatedFeeSats);
  // Paid through a third-party swap (the same split the send itself takes):
  // every Lightning payment out of Arkade. Onchain, Ark to Ark and the exit
  // are no swap.
  const viaSwap =
    effectiveSendSource !== "onchain" &&
    (isRecipientBolt11 || (isRecipientLnurl && !addressQuote?.arkAddress));
  const gotSats = invoiceCost
    ? invoiceCost.receiveSats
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
          // The address itself, unless a handle names it.
          address: sendToHeader.detail?.startsWith("@") ? null : trimmedToAddress || null,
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
                    disabled: invoiceLockedAmountRef.current || sendFailed,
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

                {lightningTopUp && onMoveToLightning ? (
                  <Alert variant="soft" accent="neutral">
                    <AlertIcon name="transfer-vertical" />
                    {t("screen.BitcoinSendScreen.lightningShortfall", {
                      amount: groupCount(lightningTopUp.shortfallSats),
                    })}
                    <AlertButton
                      accessibilityLabel={t("screen.BitcoinSendScreen.moveToLightning", {
                        amount: groupCount(lightningTopUp.moveSats),
                      })}
                      onPress={() => {
                        setFundingAsked(true);
                        onMoveToLightning(lightningTopUp.from, lightningTopUp.moveSats);
                      }}
                    >
                      {t("screen.BitcoinSendScreen.moveToLightning", {
                        amount: groupCount(lightningTopUp.moveSats),
                      })}
                    </AlertButton>
                  </Alert>
                ) : null}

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
                busy || resolvingUsername || (!recipientLooksValid && !recipientNuriUsername)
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
        viaSwap={viaSwap}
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
    </>
  );
}
