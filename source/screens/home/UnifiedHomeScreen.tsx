// @screen app.home
// Total Balance groups the real accounts into Bitcoin, Cash and Card & Banking.
// Rows select the first rail in each fixed carousel pair; the header returns
// from any rail to Total Balance. Individual rail actions stay independent.
//
// Balance sources: card/arkade-sats/wallet/rate come from the headless balance
// drivers, which run whether or not this screen is mounted; the legacy on-chain
// sats and the Wirex/wallet activation flags are read straight from their
// singleton stores.
//
// This is the app's only screen, so everything that used to depend on a tab
// being mounted lives here: the Wirex readiness poll, the support deep link's
// card-detail drain, and the overlay teardown the biometric lock relies on.
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type ImageSourcePropType, Platform } from "react-native";
import { formatUnits } from "viem";
import {
  type Accent,
  Header,
  IconButton,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  ListActionTrailingText,
  Pressable,
  Screen,
  Scroll,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
  TopbarCenter,
  TopbarLeading,
} from "@ds";
import HomeActions from "../../components/HomeActions";
import SwapStatusDetailSheet from "../swapkit/SwapStatusDetailSheet";
import MenuSheet from "../../components/MenuSheet";
import BankCardsCard from "../../components/BankCardsCard";
import WalletBlock, { type WalletBlockRow } from "../../components/WalletBlock";
import BankCardPage from "./BankCardPage";
import { holdBackgroundTime } from "../../lib/backgroundTime";
import DsSheetHost from "../../components/DsSheetHost";
import ActivityList from "../../components/ActivityList";
import { activityOrder } from "../../lib/addressBook/activityPerson";
import { useContactActivity } from "../addressBook/useContactActivity";
import { setHistoryBankReread } from "../../services/money/historyRefresh";
import ChoiceSheet from "../../components/ChoiceSheet";
import { PAY_LINK_ORIGIN } from "../../config/endpoints";
import { payLinkUrl } from "../../lib/pay/payLinkPath";
import { checkReceiveAmountSats } from "../../services/arkade/internal/receiveLimits";
import { useArkadeLightningLimits } from "../../services/arkade/lightningLimits";
import ReceiveBankScreen from "../../components/receive/ReceiveBankScreen";
import ReceiveMenuScreen from "../../components/receive/ReceiveMenuScreen";
import ReceiveBitcoinSheet from "../../components/receive/ReceiveBitcoinSheet";
import ReceivePayLinkSheet from "../../components/receive/ReceivePayLinkSheet";
import HomeMenuButton from "../../components/HomeMenuButton";
import { createArkadeLightningInvoice } from "../../services/arkade/ArkadeLightningReceiveService";
import { groupCount } from "../../lib/formatting";
import type { SwapAssetId } from "../../services/swapkit/SwapContract";
import {
  BTC_ONCHAIN_ASSET,
  EURC_BASE_TOKEN,
  USDC_BASE_TOKEN,
} from "../../services/swapkit/SwapKitStableAssets";
import { getBalancesSnapshot, subscribeBalances } from "../../services/app/BalanceDriversService";
import LogoutConfirmSheet from "../../components/LogoutConfirmSheet";
import WalletConnectSessionsSheet from "../../components/walletconnect/WalletConnectSessionsSheet";
import {
  isWalletConnectUri,
  pairWalletConnect,
} from "../../services/walletconnect/WalletConnectService";
import { requestUserLogout } from "../../services/app/UserLogoutService";
import { EURC_SCAN_TOKEN, USDC_SCAN_TOKEN } from "../../services/balance/transactions/onchainScan";
import { walletBalanceStore } from "../../services/balance/WalletBalanceStore";
import { usdcBalanceStore } from "../../services/balance/UsdcBalanceStore";
import { CURRENCIES, resolveFiatCode, type FiatCode } from "../../lib/tokens";
import {
  UNKNOWN_FIGURE,
  convertFiat,
  fiatToSatsFrom,
  formatFiat,
  heldWithHome,
  satsToFiatIn,
  sumAvailable,
} from "../../lib/currency/displayFiat";
import { useBalanceInBitcoin } from "../../lib/currency/balanceUnit";
import { useHomeCurrency } from "../../lib/currency/useHomeCurrency";
import { useHeldCurrency, useHeldCurrencyChosen } from "../../lib/currency/useHeldCurrency";
import { defaultHeldCurrency, heldCurrencyService } from "../../lib/currency/HeldCurrencyService";
import type { DisplayCurrency } from "../../lib/currency/homeCurrencyStore";
import { cardFirstSteps, cashSwapAmount } from "../../lib/send/cashSwitch";
import { readDirectSwapBalance } from "../../services/swapkit/SwapKitDirectEvmSwapService";
import { baseStableToken } from "../../services/swapkit/SwapKitStableAssets";
import { t } from "../../lib/i18n";
import { BASE_CHAIN_ID, BASE_EURC, BASE_USDC } from "../../config/network";

// Every rail is drawn with the mark the money is actually known by, not a
// generic icon — the two fiat flags from the design system's eur.svg / usa.svg,
// and each network's own logo for the rest. All eight are 512px RGBA circles
// bleeding to the edge, so one row cannot sit differently from the next. PNG
// because the DS avatar takes an image source, and RN's Image cannot render SVG.
// The card's two faces have a logo each — the same Visa mark over the currency's
// own flag. The plain mark stays on the board row, where the card is one thing.
const SEPA_LOGO = require("../../assets/rails/sepa.png");
import { ENS_PARENT_DOMAIN } from "../../config/constants";
import { BTC_LOGO, EUR_FLAG, USD_FLAG, VISA_LOGO } from "../../lib/railMarks";
import { getEthereumAddress } from "../../lib/secureKeyStorage";
import { getArkadeLnurlStatusPersisted } from "../../services/arkade/ArkadeLnurlService";
import { emitArkadeOpenUnlockWallet } from "../../services/arkade/ArkadeReceiveUnlockService";
import type { ArkadeLnurlStatus } from "../../services/arkade/types/lnurl";
import { useArkadeReceiveUnlockState } from "../bitcoin/hooks/useArkadeReceiveUnlock";
import { getRates, type FxRates } from "../../services/pricing/FxRateService";
import { bitcoinBalanceStore } from "../../services/bitcoin/BitcoinBalanceStore";
import {
  addArkadeWalletSummaryListener,
  getArkadeWalletSummarySnapshot,
  removeArkadeWalletSummaryListener,
} from "../../services/arkade/ArkadeWalletService";
import { walletService } from "../../services/bitcoin/WalletService";
import {
  boardOnchainToArkade,
  getOnchainToArkadeTransferableSats,
  offboardArkadeToOnchain,
} from "../../services/bitcoin/BtcRailTransferService";
import {
  getArkadeArkSendMinimumSats,
  readArkadeExitCost,
} from "../../services/arkade/ArkadeSendService";
import { exitSpendSats } from "../../services/arkade/internal/exitCost";
import { moveExits } from "./moveSpend";
import { arkadeSendableSats } from "../../services/arkade/internal/sendMinimums";
import { estimateOnchainSendFeeSats } from "../../services/bitcoin/OnchainSendService";
import type { ReviewConsent } from "../../services/auth/reviewConsent";
import { EventBus } from "../../services/events/AppEventBusService";
import { useWirexCard } from "../wirex/hooks/useWirexCard";
import { useWalletSendFlow } from "../wallet/hooks/useWalletSendFlow";
import SendRecipientSheet from "../../components/send/SendRecipientSheet";
import type { SendBalanceOption } from "../../components/send/SendFromRow";
import { useAddressBookContacts } from "../../components/AddressBookSuggestions";
import { contactAvatar } from "../../lib/addressBook/petAvatar";
import type { Contact, Destination } from "../../lib/addressBook/contact";
import { checkEvmRecipient, paysAssumedBase } from "../../lib/send/evmRecipientCheck";
import { sendHeader } from "../../lib/send/sendHeader";
import { isCompleteInvoice, scannedSend } from "../../lib/send/scannedSend";
import { SCAN_STAYS_OPEN } from "../../components/qrScanHold";
import { namesEvmNetwork, networkOfChainId, networkOfPrefix } from "../../lib/send/evmNetworks";
import { evmRecipientLookup } from "../../services/pay/evmRecipientLookup";
import { type PayIntent, payIntentBalances, payIntentRecipient } from "../../lib/pay/payIntent";
import { PayIntentGate, fencePayIntentResets } from "../../lib/pay/payIntentGate";
import { takePayIntent } from "../../lib/pay/payIntentStore";
import { nuriLightningAddress } from "../../lib/pay/nuriUsername";
import { resolveEnsName } from "../../lib/qr/resolveEns";
import {
  ark as arkDestination,
  baseEvm as baseDestination,
  namedEvm as namedEvmDestination,
  bitcoin as bitcoinDestination,
  evm as evmDestination,
  lightning as lightningDestination,
  parseRecipientInput,
} from "../../lib/send/recipientInput";
import {
  SEND_BALANCES,
  type SendBalance,
  type SendRecipient,
  categorySendBalance,
  defaultSendBalance,
  isBitcoinBalance,
  isSwapRoute,
  recipientFromDestinations,
  recipientRoute,
  routeFor,
  tokenDestination,
} from "../../lib/send/sendRouting";
import { nameableScan } from "../../lib/send/newRecipient";
import { createSendSaveSlot } from "../../lib/send/sendSaveSlot";
import { originBookForSave, saveSentRecipient } from "../../services/send/saveSentRecipient";
import WalletSendStablecoinModal from "../wallet/modals/WalletSendStablecoinModal";
import QrScannerModal from "../../components/QrScannerModal";
import { useWirexCardLifecycle } from "../wirex/hooks/useWirexCardLifecycle";
import { useWirexSendFlow } from "../wirex/hooks/useWirexSendFlow";
import { ADD_PAYOUT_CARD_KEY, useCardPayoutFlow } from "../wirex/hooks/useCardPayoutFlow";
import { ADD_UK_PAYEE_KEY, useUkPayoutFlow } from "../wirex/hooks/useUkPayoutFlow";
import { formatSortCodeInput } from "../../lib/wirex/ukPayments";
import WirexAppleWalletModal from "../wirex/modals/WirexAppleWalletModal";
import type { WirexBankCounterparty } from "../../lib/wirex/cardTransactions";
import BankRecipientSheet from "../../components/BankRecipientSheet";
import SepaRecipientModal from "../wirex/modals/SepaRecipientModal";
import SepaAmountConfirmationModal from "../wirex/modals/SepaAmountConfirmationModal";
import CardPayoutAddModal from "../wirex/modals/CardPayoutAddModal";
import CardPayoutAmountModal from "../wirex/modals/CardPayoutAmountModal";
import UkPayeeAddModal from "../wirex/modals/UkPayeeAddModal";
import UkPayoutAmountModal from "../wirex/modals/UkPayoutAmountModal";
import WirexCardTransactionsModal from "../wirex/WirexCardTransactionsModal";
import BitcoinSendScreen from "../bitcoin/modals/BitcoinSendScreen";
import BitcoinTransactionsModal from "../bitcoin/modals/BitcoinTransactionsModal";
import WalletTransactionsModal from "../wallet/modals/WalletTransactionsModal";
import {
  isAwaitingReplacementCard,
  isWirexBankReady,
  isWirexCardReady,
  isWirexReceiveDetailsReady,
} from "../../lib/wirex/cardState";
import {
  mayRevealCardSecrets,
  visibleBankDetails,
  visibleSwiftBankDetails,
  visibleUkBankDetails,
} from "../../lib/wirex/accountBlocked";
import { useWirexOnboarding } from "../wirex/hooks/useWirexOnboarding";
import WirexEmailEntryModal from "../wirex/modals/WirexEmailEntryModal";
import WirexCardDetailsModal from "../wirex/WirexCardDetailsModal";
import { startCardRevealFromTap } from "../../components/wirex/WirexCardSecretRows";
import { detailsSheetCardId } from "../../lib/wirex/cardState";
import MoveSheet, { type MoveOutcome } from "./MoveSheet";
import type { LightningTopUpSource } from "../../lib/send/lightningTopUp";
import { cardCreditForMove, cardSettleWalletRail, cardSwapTargetFor } from "./moveBookkeeping";
import { moveDestinationsFor as moveDestinationsForKey, moveSourcePick } from "./movePairs";
import {
  moveReservesArkadeChange,
  moveReservesOnchainFee,
  startMoveArkFloorRead,
} from "./moveSpend";
import { stableAmountText } from "../../lib/amounts";
import {
  DIRECT_SWAP_SETTLED_EVENT,
  type DirectSwapSettled,
} from "../../services/swapkit/SwapKitDirectEvmSwapService";
import { MoneyInFlightStore, type MoneyInFlight } from "../../services/money/MoneyInFlightStore";
import { inFlightAsWalletTransfers, inFlightRowsFor } from "../../services/money/inFlightRows";
import {
  clearPendingHomeRail,
  HOME_OPEN_RAIL_EVENT,
  type RailKey,
  takePendingHomeRail,
} from "./rails";
import { sortByValueDescending, ungroupedCount } from "./homeCarousel";
import { applyVerifiedHomeHandle } from "./homeIdentity";
import SettingsScreen from "../settings/SettingsScreen";
import AddressBookScreen from "../addressBook/AddressBookScreen";
import EsimScreen from "../esim/EsimScreen";
import { startEsimTracking } from "../../services/esim/EsimService";
import {
  type PayCategory,
  payCategoryOf,
  routeDestination,
  type SaveOffer,
  type SendRoute,
} from "../addressBook/addressBookModel";
import { isValidEvmAddress } from "../../lib/validation";
import { getAddressBook } from "../../services/addressBook/AddressBookService";
import { verificationRow, wirexActivationStep } from "../settings/settingsModel";
import { closeSettings, openSettings, useSettingsOpen } from "../settings/settingsVisibility";
import { homeOverviewGroups, overviewFigure } from "./homeOverview";
import { useCardDetailDeepLink } from "./hooks/useCardDetailDeepLink";
import { useWirexCardReadyPoll } from "./hooks/useWirexCardReadyPoll";
import SweepClaimSheet from "../swapkit/SweepClaimSheet";
import { checkSwapKitSweep } from "../../services/swapkit/SwapKitV2SweepService";
import type { SwapKitV2SweepResult } from "../../services/swapkit/SwapKitV2SweepService";
import { wirexAccountService } from "../../services/wirex/WirexAccountService";
import {
  WirexWithdrawUnconfirmedError,
  type WirexWithdrawAsset,
} from "../../services/wirex/WirexService";
import { foundMoneyAmount } from "../../lib/wirex/cardFoundMoney";
import { reportErrorToSupport } from "../../lib/support/reportErrorToSupport";
import { isUserCancelledAuth } from "../../lib/support/isUserCancelledAuth";
import { sendDollarToCard, sendEuroToCard } from "../../services/wallet/CardTransferService";
import { withCardTransferPill } from "../../services/wallet/CardTransferPill";
import {
  parkOptimisticMove,
  rememberOptimisticMove,
  settleOptimisticMove,
  takeEarlySettlement,
  takeOptimisticMove,
} from "../../lib/balance/pendingOptimisticMoves";
import { setPaymentJourneySource } from "../../lib/pay/paymentJourney";

type Rail = {
  key: RailKey;
  label: string;
  /** The rail's own logo — every rail has one, so no rail draws an icon. */
  image: number;
  /** The Send accent on this rail's detail screen. */
  accent: Accent;
  /** This rail's balance in its own unit, formatted. */
  amount: string;
  /**
   * The same balance as a number — what a move from this rail may spend. Null
   * when it is genuinely UNKNOWN, which is not the same as zero: a cap invented
   * from a figure nobody has read yet is a cap on the wrong money.
   */
  available: number | null;
  /** False for a rail whose balance is already stated by another row. */
  showAmount?: boolean;
  /** One ungrouped line for compact balance lists. */
  listFigure: string;
  /** The balance in the display currency, used only for visual descending order. */
  homeValue: number | null;
  /** The same balance converted to the other currency, formatted. */
  converted: string;
  /**
   * The same two figures written with the currency glyph — what the balance
   * region states. A row has a whole line for its figure and states the ISO
   * code; the region's figure is 3xl, where three letters crowd the number off
   * the line.
   */
  glyph: { amount: string; converted: string };
};

// Stable identity: a fresh array literal would re-run the feed load on every
// render of the transactions modal.
const IBAN_HISTORY_RAILS: Array<"card" | "bank" | "deposits"> = ["bank"];

declare const __DEV__: boolean | undefined;

// The debug hub's way in. It hung on the Nuri logo while the tabs existed; the
// greeting is this screen's equivalent — a title nobody taps by accident eight
// times in under a second.
const DEBUG_UI_ENABLED = typeof __DEV__ !== "undefined" && __DEV__ === true;
const DEBUG_TAP_THRESHOLD = 8;
const DEBUG_TAP_TIMEOUT_MS = 800;

// iOS cannot present a sheet in the same tick another is dismissed (#522).
const MODAL_HANDOFF_DELAY_MS = Platform.OS === "ios" ? 350 : 0;

// What each rail is called in the swap contract. This is only the NAME: which
// pairs actually work is answered by pricing them, never by a table here.
//
// Both bitcoin rows carry the app's one Bitcoin identity — the engines resolve
// the wallet that funds or receives a swap themselves, and the contract has no
// asset for the legacy on-chain one. A rail with no name here is a balance no
// swap engine can address, so the Move sheet transfers it instead of pricing
// it.
// The rails counted in dollars. Everything else on this screen is the home
// currency or sats, so this is the one question a figure has to ask before it
// picks a formatter or a conversion.
// The card counts in the user's main currency, which it settles in.
const railFiat = (key: string | null | undefined, home: FiatCode): FiatCode =>
  key === "dollar" ? "USD" : isCardRail(key) ? home : "EUR";
// The Wirex account, whichever face names it.
const isCardRail = (key: string | null | undefined) => key === "iban" || key === "visa";
const isBtcRail = (key: string | null | undefined) => key === "arkade" || key === "onchain";

// A send that swaps on the way: the Move card with the recipient as its fixed
// destination. `fiat` is what they receive, null for Bitcoin.
const SEND_RECIPIENT_RAIL = "recipient";
type SendSwapTarget = {
  recipient: SendRecipient;
  address: string;
  fiat: "EUR" | "USD" | null;
  asset: SwapAssetId;
  /** A payment request: exactly this arrives (sats for Bitcoin). */
  exactReceive?: number;
};
// How long an amount screen takes to cover the screen it opened over, before
// that one closes underneath it (the sheet's entering animation).
const SEND_SCREEN_HANDOVER_MS = 400;
/** How many payments All balances shows before "See all". */
/** Which amount screen pays a recipient from a balance. */
const sendScreenOf = (
  balance: SendBalance,
  recipient: SendRecipient,
): "wallet" | "bitcoin" | "move" => {
  const route = recipientRoute(balance, recipient);
  if (route?.kind === "evm-direct") return "wallet";
  if (route?.kind === "bitcoin-direct") return "bitcoin";
  return "move";
};
const shortAddress = (address: string) =>
  address.length > 14 ? `${address.slice(0, 6)}\u2026${address.slice(-4)}` : address;

const RAIL_SWAP_ASSET: Partial<Record<RailKey, SwapAssetId>> = {
  wallet: EURC_BASE_TOKEN.asset,
  dollar: USDC_BASE_TOKEN.asset,
  arkade: BTC_ONCHAIN_ASSET,
  onchain: BTC_ONCHAIN_ASSET,
};

// One figure, two writings. Everywhere an amount shares its line with other
// text — a row, a sheet, a history entry — it states the ISO code, which reads
// the same in every language. The balance region is the exception: its figure is
// 3xl and alone on its line, so it states the glyph and a long balance still
// fits. The digits themselves are formatted once, for both writings.
const BTC_GLYPH = "₿";
const satsDigits = (n: number) => groupCount(n);

const subscribeBitcoinBalance = (listener: () => void) =>
  bitcoinBalanceStore.subscribe(() => listener());
const getBitcoinBalanceSnapshot = () => bitcoinBalanceStore.getSnapshot();
const subscribeAddress = (listener: () => void) => walletService.subscribeAddress(() => listener());
const getAddressSnapshot = () => walletService.getAddressSnapshot();

export type UnifiedHomeScreenProps = {
  // The handle this session just signed in as, when the sign-in itself resolved
  // one (a `/@handle` link). It is the only source that is already available at
  // first paint — everything else has to wait for the LNURL status fetch — so the
  // greeting starts from it instead of showing its nameless fallback first.
  signedInHandle?: string | null;
};

/** The wallet's real onchain balance of one cash stable (not the shown figure). */
async function readCashOnchain(fiat: FiatCode): Promise<number> {
  const eoa = await getEthereumAddress();
  if (!eoa) throw new Error("Ethereum wallet address not available.");
  return readDirectSwapBalance(baseStableToken(fiat === "USD" ? "USDC_BASE" : "EURC_BASE"), eoa);
}

const UnifiedHomeScreen: React.FC<UnifiedHomeScreenProps> = ({ signedInHandle }) => {
  // Every figure comes from the headless drivers, so the screen needs no parent
  // to feed it and nothing has to stay mounted for a balance to stay fresh.
  const balances = useSyncExternalStore(subscribeBalances, getBalancesSnapshot);
  const cardBalance = balances.cardBalanceEur ?? 0;
  const bitcoinBalanceSats = balances.bitcoinSats;
  const walletBalance = balances.walletBalanceEur;
  const btcFiatRate = balances.btcFiatRate;
  // The display currency every converted figure is stated in. The BTC rate may
  // briefly still be quoted in the previous one after a switch; the helpers
  // bridge that with FX (or say "unknown") until the store re-reads it.
  const home = useHomeCurrency();
  // The cash currency: the stable held and paid from, and the card's. Figures
  // are written in the display currency (`home`); money moves in this one.
  const heldFiat = useHeldCurrency();
  const heldChosen = useHeldCurrencyChosen();
  const btcRateCurrency = resolveFiatCode(balances.btcFiatCurrency);
  const [homeIdentity, setHomeIdentity] = useState(() =>
    applyVerifiedHomeHandle(null, signedInHandle, ENS_PARENT_DOMAIN),
  );
  const username = homeIdentity?.username ?? null;
  // Receive's own screens (home-receive-add.html): from a bitcoin wallet, your
  // bank, or the payment link; Back returns to the Receive menu.
  const [receiveScreen, setReceiveScreen] = useState<"bitcoin" | "link" | "bank" | null>(null);
  // The Lightning corridor's live limits, read while the bitcoin receive screen is up.
  const lightningLimits = useArkadeLightningLimits(receiveScreen === "bitcoin");
  const [evmAddress, setEvmAddress] = useState<string | null>(null);

  const [fxRates, setFxRates] = useState<FxRates | null>(null);
  // Real FX rates, so held euros and dollars can join the display-currency
  // total. A missed read is retried on the next display-currency switch.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `home` is the retry trigger, not a value read
  useEffect(() => {
    if (fxRates) return;
    let cancelled = false;
    getRates()
      .then((rates) => {
        if (!cancelled) setFxRates(rates);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [home, fxRates]);
  const bitcoinSnapshot = useSyncExternalStore(subscribeBitcoinBalance, getBitcoinBalanceSnapshot);
  const addressSnapshot = useSyncExternalStore(subscribeAddress, getAddressSnapshot);
  const wirex = useWirexCard();
  const settingsOpen = useSettingsOpen();
  const [addressBookOpen, setAddressBookOpen] = useState(false);
  const [esimOpen, setEsimOpen] = useState(false);
  const [connectedSitesOpen, setConnectedSitesOpen] = useState(false);
  // eSIM orders this wallet paid are claimed app-wide, not only while the eSIM
  // page is open: a paid order must always end up as an installable eSIM.
  useEffect(() => startEsimTracking(), []);
  // The account email is pinned during Wirex onboarding; Settings lists it only
  // when there is one.
  const debugTapCountRef = useRef(0);
  const debugTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The Move card's hand-off waits out the closing chooser (see `openMove`), so
  // the wait outlives the tap: a reset arriving inside it has nothing to close
  // yet, and the card would open afterwards on rails chosen before the takeover.
  const moveHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelMoveHandoff = useCallback(() => {
    if (moveHandoffTimerRef.current) {
      clearTimeout(moveHandoffTimerRef.current);
      moveHandoffTimerRef.current = null;
    }
  }, []);
  // Opening a sheet as another closes (iOS cannot present both in one tick).
  // One timer for all of them, so the app-wide reset cancels any that is
  // still waiting instead of opening it over a lock or a logout.
  const handOff = useCallback(
    (open: () => void) => {
      cancelMoveHandoff();
      moveHandoffTimerRef.current = setTimeout(() => {
        moveHandoffTimerRef.current = null;
        open();
      }, MODAL_HANDOFF_DELAY_MS);
    },
    [cancelMoveHandoff],
  );

  const handleGreetingPress = useCallback(() => {
    if (!DEBUG_UI_ENABLED) return;
    debugTapCountRef.current += 1;
    if (debugTapTimerRef.current) clearTimeout(debugTapTimerRef.current);
    debugTapTimerRef.current = setTimeout(() => {
      debugTapCountRef.current = 0;
      debugTapTimerRef.current = null;
    }, DEBUG_TAP_TIMEOUT_MS);
    if (debugTapCountRef.current < DEBUG_TAP_THRESHOLD) return;
    debugTapCountRef.current = 0;
    if (debugTapTimerRef.current) {
      clearTimeout(debugTapTimerRef.current);
      debugTapTimerRef.current = null;
    }
    try {
      EventBus.emit("debug:openHub");
    } catch {}
  }, []);
  // Issuing, closing, revealing and the Apple Wallet add for the account's card.
  // It owns the details sheet, so `reveal` here is that sheet's state.
  const lifecycle = useWirexCardLifecycle(wirex);
  const reveal = lifecycle.reveal;
  // Approval and card issuance both land asynchronously and through no channel
  // the app listens on, so the rails only flip on their own because of this.
  const readiness = useWirexCardReadyPoll(wirex);
  // Wirex is the only banking partner, so the board's "Add virtual account"
  // row IS its signup: it shows while the user has no account, and the
  // "Visa and IBAN" row replaces it once they do.
  const onboarding = useWirexOnboarding({
    onKycFinished: readiness.onKycFinished,
    username,
  });
  // Euro and Dollar send through the wallet's own flow — the choice sheet,
  // the scanner and the transfer sheet are the production ones.
  const walletSend = useWalletSendFlow();
  // Withdraw + SEPA for the two Wirex faces.
  const wirexBankReady = isWirexBankReady(wirex);
  // Receiving shows the IBAN or the SWIFT account (#264), so either opens it.
  const wirexReceiveReady = isWirexReceiveDetailsReady(wirex);
  const wirexSend = useWirexSendFlow({ bankReady: wirexBankReady });
  const cardPayout = useCardPayoutFlow(handOff);
  const ukPayout = useUkPayoutFlow(handOff);
  // Subscribe-only: the App-level monitor owns the refreshing. Read here for the
  // arkade rail's pending-sweep row.
  const unlockState = useArkadeReceiveUnlockState();
  // Which rail's transaction list is open.
  const [historyRail, setHistoryRail] = useState<RailKey | "bitcoin" | null>(null);
  // Euro/dollar that has left the wallet and not settled — the rails' in-flight
  // rows, and the history modal's own pending section.
  const [moneyInFlight, setMoneyInFlight] = useState<MoneyInFlight[]>([]);
  // Sats in the arkade wallet that cannot be spent yet — a VTXO still being
  // finalized, typically the change of a send. Deliberately outside the headline
  // balance (a balance that cannot be sent is a lie) and with no history row of
  // its own, so without this the money simply looks gone. Same figure the
  // activity screen shows under "Pending".
  const [pendingVtxoSats, setPendingVtxoSats] = useState(0);
  // Sats that have been broadcast and not settled — the "Sending" row. The
  // store is written by every send, and until it was read here a send that
  // closed its sheet before history caught up left no sign that it happened.
  // Which bitcoin rail is sending. The row IS the source, so there is no
  // source picker and no send-choice sheet in between.
  const [btcSendSource, setBtcSendSource] = useState<"arkade" | "onchain" | null>(null);
  const [btcSendPrefill, setBtcSendPrefill] = useState<string | undefined>(undefined);
  // A payment request's own amount, when the code carried one. Dropping it sent
  // the user to an empty keypad to guess what they owe.
  const [btcSendAmountSats, setBtcSendAmountSats] = useState<string | undefined>(undefined);
  const [scanVisible, setScanVisible] = useState(false);
  // The one send flow: the recipient step, then the amount screen of the
  // balance that pays. `send` is who it goes to and which balance pays, for
  // as long as one of its screens is open; the balances a Send started from
  // (its card) are preferred when they can pay.
  const [recipientSheetOpen, setRecipientSheetOpen] = useState(false);
  // Text the scanner's Paste read but could not route (a Nuri username): the
  // recipient field opens with it once, so one Paste is enough (#1705).
  const [recipientEntryPrefill, setRecipientEntryPrefill] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!recipientSheetOpen) setRecipientEntryPrefill(undefined);
  }, [recipientSheetOpen]);
  const [scanFromSend, setScanFromSend] = useState(false);
  const [send, setSend] = useState<{ recipient: SendRecipient; balance: SendBalance } | null>(null);
  const sendStartRef = useRef<readonly SendBalance[]>([]);
  // A scanned address no one has yet: the recipient step reopens on its form
  // so the user can name it.
  const [recipientPrefill, setRecipientPrefill] = useState<string | null>(null);
  // A recipient the user named is saved as a contact once their send went
  // out, into the book taken when they were chosen: bound to the send attempt
  // (lib/send/sendSaveSlot).
  const saveSlotRef = useRef(
    createSendSaveSlot<SendRecipient, ReturnType<typeof originBookForSave>>(),
  );
  // A send that swaps on the way runs on the Move card, with the recipient as
  // its fixed destination.
  const [sendSwap, setSendSwap] = useState<SendSwapTarget | null>(null);
  const sendContacts = useAddressBookContacts(true);
  const [swapVisible, setSwapVisible] = useState(false);
  const [swapFrom, setSwapFrom] = useState<RailKey | null>(null);
  const [swapTo, setSwapTo] = useState<RailKey | null>(null);
  // Add money fixes the card's end as the destination, Send as the source.
  // Exchange: the source picks the direction, cash buys and bitcoin sells.
  const [moveLock, setMoveLock] = useState<"to" | "exchange" | null>(null);
  // The balances the Move sheet's "From" chip offers; null = every one that reaches it.
  const [moveSources, setMoveSources] = useState<string[] | null>(null);
  // The amount the Move sheet opens with, and the cash currency it switches
  // to once its swap went out (Settings > Cash currency).
  const [movePreset, setMovePreset] = useState<number | undefined>(undefined);
  // Exactly this arrives on the destination (sats moved to Bitcoin Lightning
  // to pay an invoice): quoted on the receive side, like a payment request
  // (#1709).
  const [moveExactReceive, setMoveExactReceive] = useState<number | undefined>(undefined);
  const [cashSwitch, setCashSwitch] = useState<DisplayCurrency | null>(null);
  // The card's money in the Move's source currency, withdrawn first on the
  // same screen (#2194); `wallet` is what the wallet showed beside it.
  const [moveCardFirst, setMoveCardFirst] = useState<{
    fiat: FiatCode;
    amount: number;
    wallet: number;
  } | null>(null);
  // The relays were asked for this wallet's cash currency (newest choice wins
  // on every device); no swap is offered before that.
  // Only a read that completed counts (sentinel review of #1875, 26 Nov
  // 2026): a timeout leaves it false, and the home asks again on its next
  // mount, so nothing swaps on a choice that may be stale.
  const [heldSynced, setHeldSynced] = useState(heldCurrencyService.isSynced());
  useEffect(() => {
    let live = true;
    void heldCurrencyService.syncFromRelays().then((answered) => {
      if (live && answered) setHeldSynced(true);
    });
    return () => {
      live = false;
    };
  }, []);
  // All balances' Receive and Exchange menus.
  const [homeMenu, setHomeMenu] = useState<"receive" | "exchange" | null>(null);
  // The Bank & card page, opened from the home's Bank & card card.
  const [bankPageOpen, setBankPageOpen] = useState(false);
  // The whole combined history, opened from "See all".
  const [activityOpen, setActivityOpen] = useState(false);
  const [onchainToArkadeAvailableSats, setOnchainToArkadeAvailableSats] = useState<number | null>(
    null,
  );
  // The Ark node's VTXO floor, read while a move out of Arkade is open: the
  // change of that move's offchain send may not fall under it (#1709).
  const [moveArkMinSats, setMoveArkMinSats] = useState<number | null>(null);
  // Which bitcoin wallet pays for a top-up. Named explicitly because the
  // service treats "unspecified" as arkade.
  // Which currency a bitcoin top-up settles into. The card holds both, and the
  // destination rail the move named is the only thing that says which.
  // Sats the Move sheet already collected. Null when the top-up was opened on
  // its own (Add money), where the keypad is where the amount comes from.
  // Balances stranded on other chains, found by a throttled scan. A null result
  // (nothing found, or the scan failed) shows nothing.
  const [sweepResult, setSweepResult] = useState<SwapKitV2SweepResult | null>(null);

  useEffect(() => {
    setHomeIdentity((current) =>
      applyVerifiedHomeHandle(current, signedInHandle, ENS_PARENT_DOMAIN),
    );
  }, [signedInHandle]);

  // The handle behind the greeting. The persisted snapshot is empty on the first
  // sign-in of a browser/device: the status is fetched by the login bootstrap,
  // which is dispatched un-awaited and resolves after this screen has mounted. A
  // one-shot read therefore left the greeting on its nameless fallback until the
  // user reloaded the page — so this also listens for the status the hydrate
  // broadcasts, which is what makes the name appear without a reload.
  useEffect(() => {
    let cancelled = false;
    // A status from the event wins over the persisted read, whichever order they
    // resolve in: the event carries the live server answer, the snapshot on disk
    // is whatever the previous session happened to leave behind.
    let appliedLiveStatus = false;
    // Only a status that carries a handle is ever applied. The hydrate also
    // broadcasts an empty one when it had no cached PRF assertion to check with,
    // and that means "not known yet", not "this account has no handle" — acting on
    // it would blank a name that is correct. Nothing is lost by ignoring it: a
    // credential switch either reloads the page or unmounts this screen, so there
    // is never a previous account's name left here to clear.
    const applyHandle = (handle: string) => {
      if (!handle) return;
      setHomeIdentity((current) => applyVerifiedHomeHandle(current, handle, ENS_PARENT_DOMAIN));
    };
    // LNURL handles are stored lowercase; the greeting addresses a person.
    const readHandle = (status: ArkadeLnurlStatus | null | undefined): string =>
      status?.registered ? (status.username ?? "").trim() : "";
    const unsubscribeStatus = EventBus.on<ArkadeLnurlStatus>("arkade:lnurl:status", (status) => {
      if (cancelled) return;
      const handle = readHandle(status);
      if (!handle) return;
      appliedLiveStatus = true;
      applyHandle(handle);
    });
    (async () => {
      try {
        const persisted = await getArkadeLnurlStatusPersisted();
        if (!cancelled && !appliedLiveStatus) applyHandle(readHandle(persisted));
      } catch {}
      try {
        // The address is public — read the cached EOA, never a PRF/biometric.
        setEvmAddress(await getEthereumAddress());
      } catch {}
    })();
    return () => {
      cancelled = true;
      unsubscribeStatus();
    };
  }, []);

  // Everything in flight, from the one list that names BOTH of a move's
  // screens. Every rail and every history list reads only this.
  useEffect(() => {
    const read = () => {
      try {
        setMoneyInFlight(MoneyInFlightStore.list());
      } catch {}
    };
    void MoneyInFlightStore.hydrate().then(read);
    return EventBus.on(MoneyInFlightStore.CHANGED, read);
  }, []);

  useEffect(() => {
    const read = () => {
      const sats = Number(getArkadeWalletSummarySnapshot()?.debugPendingVtxoTotalSats || 0);
      setPendingVtxoSats(Number.isFinite(sats) ? Math.max(0, Math.trunc(sats)) : 0);
    };
    read();
    // The summary itself, not only the events that happen to precede it: a
    // settle refreshes the summary without emitting any of these, and the row
    // then states a figure from before it ran.
    addArkadeWalletSummaryListener(read);
    const offs = [
      EventBus.on("bitcoin:refresh", read),
      EventBus.on("arkade:receiveUpdated", read),
      EventBus.on("transactions:refresh", read),
    ];
    return () => {
      removeArkadeWalletSummaryListener(read);
      for (const off of offs) off();
    };
  }, []);

  // Money the user owns on chains this app does not list. The scan takes
  // seconds and is throttled inside the service, so one run per mount is
  // enough to greet them with the claim sheet.
  useEffect(() => {
    void checkSwapKitSweep({ force: false }).then((result) => {
      if (result) setSweepResult(result);
    });
  }, []);

  // A transfer that reverted: the euros never moved, so both sides of it have to
  // be taken back — the debit shown on the wallet and, for a top-up, the credit
  // shown on the card. Each side is claimed by its own scope; a mined transfer
  // just drops the entries.
  useEffect(() => {
    return EventBus.on<{ txHash?: string | null; reverted?: boolean }>(
      "wallet:transferSettled",
      (payload) => {
        const walletHandle = takeOptimisticMove("wallet", payload?.txHash);
        const dollarHandle = takeOptimisticMove("dollar", payload?.txHash);
        const cardHandle = takeOptimisticMove("card", payload?.txHash);
        if (!payload?.reverted) return;
        if (walletHandle != null) {
          walletBalanceStore.revertOptimisticBalance(walletHandle);
          void walletBalanceStore.refresh();
        }
        if (dollarHandle != null) {
          usdcBalanceStore.revertOptimisticBalance(dollarHandle);
          void usdcBalanceStore.refresh();
        }
        if (cardHandle != null) {
          wirexAccountService.revertOptimisticBalance(cardHandle);
          void wirexAccountService.silentRefresh(true);
        }
      },
    );
  }, []);

  // A swap that settled ON the card: its credit was shown the moment the order
  // was created, and only this outcome can confirm or undo it. The same handler
  // serves a run the user watched and one that finished while the app was
  // closed — the resume path announces terminal orders exactly like the
  // foreground one, which is the only way a restart's stale figure is corrected.
  useEffect(() => {
    return EventBus.on<DirectSwapSettled>(DIRECT_SWAP_SETTLED_EVENT, (payload) => {
      if (payload?.destination !== "card") return;
      // When the credit is not parked yet, the outcome is kept for it: see onExecuted below.
      const handle = settleOptimisticMove("card", payload.txId, payload.ok === true);
      if (!payload.ok && handle != null) {
        wirexAccountService.revertOptimisticBalance(handle);
      }
      // Refreshed either way: on success Wirex now holds the real figure, and on
      // failure the reverted card must not be left showing this session's guess.
      void wirexAccountService.silentRefresh(true);
    });
  }, []);

  const satsStr = useCallback((n: number) => `BTC ${satsDigits(n)}`, []);
  const satsGlyph = useCallback((n: number) => `${BTC_GLYPH} ${satsDigits(n)}`, []);
  const listSatsStr = useCallback((n: number) => `BTC ${ungroupedCount(n)}`, []);
  // A balance in the currency it is HELD in — the euro rails in EUR, the dollar
  // rails in USD, whatever the display currency is. Null is the unknown mark, so
  // a rail whose first read has not landed never prints a balance it does not
  // have (#1430).
  const heldStr = useCallback((n: number | null, code: FiatCode) => formatFiat(n, code), []);
  const heldGlyph = useCallback(
    (n: number | null, code: FiatCode) => formatFiat(n, code, { style: "glyph" }),
    [],
  );
  // A figure CONVERTED into the display currency. Null is unknown ("—").
  const homeStr = useCallback((n: number | null) => formatFiat(n, home), [home]);
  const homeGlyph = useCallback(
    (n: number | null) => formatFiat(n, home, { style: "glyph" }),
    [home],
  );
  const heldList = useCallback(
    (n: number | null, code: FiatCode) => heldWithHome(n, code, home, fxRates),
    [home, fxRates],
  );

  // BtcFiatRateStore already falls back to its cache, so a failed live fetch
  // still yields a rate here.
  const rate = btcFiatRate != null && Number.isFinite(btcFiatRate) ? btcFiatRate : null;
  const btcQuote = useMemo(() => ({ rate, currency: btcRateCurrency }), [rate, btcRateCurrency]);
  // Held fiat → display currency. Null while FX is unavailable: the row still
  // renders its own money, it just cannot join the converted total yet.
  const toHome = useCallback(
    (amount: number, held: FiatCode) => convertFiat(amount, held, home, fxRates),
    [home, fxRates],
  );
  const satsToHome = useCallback(
    (sats: number) => satsToFiatIn(sats, home, btcQuote, fxRates),
    [home, btcQuote, fxRates],
  );
  const fiatToSats = useCallback(
    (amount: number, held: FiatCode) => fiatToSatsFrom(amount, held, btcQuote, fxRates),
    [btcQuote, fxRates],
  );
  const satsOrUnknown = useCallback(
    (sats: number | null, glyph = false) =>
      sats === null ? UNKNOWN_FIGURE : glyph ? satsGlyph(sats) : satsStr(sats),
    [satsStr, satsGlyph],
  );

  // Which modules exist for this user. Everything below keys off these two.
  const onchainActive = Boolean(addressSnapshot.musig2Address.trim());
  // Approved is not ready: Wirex issues the card and the bank account moments
  // later, and until the card id, balance and smart account are in, the Wirex
  // rails have no figures to state. They stay listed (tapping still starts or
  // resumes signup) — they just do not claim a balance they cannot read yet.
  const cardActive = isWirexCardReady(wirex);

  const arkadeSats = Math.max(0, Math.trunc(bitcoinBalanceSats));
  const onchainSats = onchainActive
    ? Math.max(0, Math.trunc(bitcoinSnapshot.bitcoinBalance.byChannel.onchain))
    : 0;
  // Sats on their way into the onchain wallet (an exit landing, a payment
  // still unconfirmed): never balance; while there are any, the menu button
  // shows its in-progress spinner, as for every other payment (#2124).
  const onchainPendingSats = onchainActive
    ? Math.max(0, Math.trunc(bitcoinSnapshot.bitcoinBalance.detail.onchain.pendingIncoming ?? 0))
    : 0;
  const onchainSpendableSats = Math.max(
    0,
    Math.trunc(bitcoinSnapshot.bitcoinBalance.detail.onchain.spendable ?? onchainSats),
  );
  // Any move out of the on-chain wallet pays the miner fee on top (#1341), so
  // its source states the balance net of that fee, whatever the destination.
  useEffect(() => {
    if (!swapVisible || !moveReservesOnchainFee(swapFrom, swapTo)) {
      setOnchainToArkadeAvailableSats(null);
      return;
    }
    let cancelled = false;
    setOnchainToArkadeAvailableSats(null);
    void getOnchainToArkadeTransferableSats(onchainSpendableSats).then((available) => {
      if (!cancelled) setOnchainToArkadeAvailableSats(available);
    });
    return () => {
      cancelled = true;
    };
  }, [swapVisible, swapFrom, swapTo, onchainSpendableSats]);
  // What the onchain wallet could move to Bitcoin Lightning, net of the miner
  // fee, read while a Bitcoin send is open: an invoice larger than the
  // Lightning balance offers to move the difference from it (#1709).
  const [sendOnchainTopUpSats, setSendOnchainTopUpSats] = useState<number | null>(null);
  useEffect(() => {
    setSendOnchainTopUpSats(null);
    if (btcSendSource === null || !onchainActive || onchainSpendableSats <= 0) return;
    let cancelled = false;
    void getOnchainToArkadeTransferableSats(onchainSpendableSats)
      .then((available) => {
        if (!cancelled) setSendOnchainTopUpSats(available);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [btcSendSource, onchainActive, onchainSpendableSats]);
  useEffect(
    () =>
      startMoveArkFloorRead({
        active: swapVisible && moveReservesArkadeChange(swapFrom, swapTo),
        read: getArkadeArkSendMinimumSats,
        set: setMoveArkMinSats,
      }),
    [swapVisible, swapFrom, swapTo],
  );
  const walletEur = walletBalance ?? 0;
  // The dollar rail's figure comes from the same headless driver every other
  // balance does — owning it in this screen meant only this screen could move it,
  // and a send had nothing to hand back when it needed taking back.
  const usdcBalance = balances.walletBalanceUsd;

  // The app has one scanner. The home's scan button and a euro/dollar screen's
  // Send both open it, and it routes on what the code is, never on the page.
  const closeScanner = useCallback(() => setScanVisible(false), []);
  // A scanned invoice that states its amount is reviewed over the scanner
  // (operation.html 9): the scanner stays open, reading nothing, under it.
  const [btcOverScanner, setBtcOverScanner] = useState(false);
  // Which amount screen the last openSend opened.
  const openedSendRef = useRef<"bitcoin" | "other">("other");
  // Each opening and closing of the scanner is a new session: a scan whose
  // recipient check outlives its session is dropped (#1783).
  const scanSessionRef = useRef(0);
  useEffect(() => {
    scanSessionRef.current += 1;
  }, [scanVisible]);
  // Scan, recipient step and every amount screen are one payment: while any is
  // open, App holds a renewal-only lock screen back (#1978).
  const paymentScreenOpen =
    scanVisible ||
    recipientSheetOpen ||
    btcSendSource !== null ||
    swapVisible ||
    walletSend.isSendToWalletVisible;
  useEffect(() => {
    setPaymentJourneySource("home_send", paymentScreenOpen);
  }, [paymentScreenOpen]);
  useEffect(() => () => setPaymentJourneySource("home_send", false), []);
  const addressBookOpenRef = useRef(addressBookOpen);
  addressBookOpenRef.current = addressBookOpen;

  // Home includes every rail, even before its address/account is ready.
  const homeRails: Rail[] = useMemo(() => {
    const list: Rail[] = [];
    const bitcoinRail = (
      key: "onchain" | "arkade",
      label: string,
      image: number,
      sats: number,
    ): Rail => {
      const homeValue = satsToHome(sats);
      return {
        key,
        label,
        available: sats,
        image,
        accent: "orange",
        amount: satsStr(sats),
        converted: homeStr(homeValue),
        listFigure:
          homeValue === null
            ? listSatsStr(sats)
            : `${listSatsStr(sats)} \u2248 ${formatFiat(homeValue, home, { grouped: false })}`,
        homeValue,
        glyph: { amount: satsGlyph(sats), converted: homeGlyph(homeValue) },
      };
    };
    list.push(bitcoinRail("onchain", t("screen.HomeScreen.railBitcoin"), BTC_LOGO, onchainSats));
    list.push(
      bitcoinRail("arkade", t("screen.HomeScreen.railBitcoinLightning"), BTC_LOGO, arkadeSats),
    );
    // Listed unconditionally: gating it on the first read made the row appear
    // late and shove the rows under it down. Until the chain answers its figure
    // is unknown, never a 0 the account does not hold (#1430).
    const usdSats = usdcBalance === null ? null : fiatToSats(usdcBalance, "USD");
    list.push({
      key: "dollar",
      label: t("screen.HomeScreen.railDollar"),
      available: usdcBalance,
      image: USD_FLAG,
      accent: "lilac",
      amount: heldStr(usdcBalance, "USD"),
      converted: satsOrUnknown(usdSats),
      listFigure: heldList(usdcBalance, "USD"),
      homeValue: usdcBalance === null ? null : toHome(usdcBalance, "USD"),
      glyph: {
        amount: heldGlyph(usdcBalance, "USD"),
        converted: satsOrUnknown(usdSats, true),
      },
    });
    const walletSats = walletBalance === null ? null : fiatToSats(walletBalance, "EUR");
    list.push({
      key: "wallet",
      label: t("screen.HomeScreen.railEuro"),
      available: walletBalance,
      image: EUR_FLAG,
      accent: "lilac",
      amount: heldStr(walletBalance, "EUR"),
      converted: satsOrUnknown(walletSats),
      listFigure: heldList(walletBalance, "EUR"),
      homeValue: walletBalance === null ? null : toHome(walletBalance, "EUR"),
      glyph: {
        amount: heldGlyph(walletBalance, "EUR"),
        converted: satsOrUnknown(walletSats, true),
      },
    });
    // One Wirex balance, spendable from either face. On the card it is the
    // whole account — both pockets summed in EUR — so the card states it in the
    // display currency (its screen itemises the pockets as held). The IBAN is a
    // euro account and states it in euros.
    const wirexEur = cardActive ? cardBalance : wirex.loading ? null : 0;
    const wirexHome = wirexEur === null ? null : toHome(wirexEur, "EUR");
    const wirexSats = wirexEur === null ? null : fiatToSats(wirexEur, "EUR");
    const wirexConverted = satsOrUnknown(wirexSats);
    list.push({
      key: "visa",
      label: t("screen.HomeScreen.railVisa"),
      available: wirexEur,
      image: VISA_LOGO,
      accent: "neutral",
      amount: homeStr(wirexHome),
      converted: wirexConverted,
      listFigure: formatFiat(wirexHome, home, { grouped: false }),
      homeValue: wirexHome,
      glyph: { amount: homeGlyph(wirexHome), converted: satsOrUnknown(wirexSats, true) },
    });
    list.push({
      key: "iban",
      label: t("screen.HomeScreen.railIban"),
      available: wirexEur,
      image: SEPA_LOGO,
      accent: "neutral",
      // The board states the Wirex balance ONCE, on the card row: both faces
      // spend the same money, so printing it twice reads as two balances. The
      // rail still carries it for the detail screen and the Move sheet — only
      // the home row stays silent.
      showAmount: false,
      amount: heldStr(wirexEur, "EUR"),
      converted: wirexConverted,
      listFigure: heldList(wirexEur, "EUR"),
      homeValue: wirexHome,
      glyph: { amount: heldGlyph(wirexEur, "EUR"), converted: satsOrUnknown(wirexSats, true) },
    });
    return list;
  }, [
    arkadeSats,
    onchainSats,
    cardActive,
    wirex.loading,
    walletBalance,
    cardBalance,
    usdcBalance,
    home,
    satsStr,
    satsGlyph,
    listSatsStr,
    heldStr,
    heldGlyph,
    heldList,
    homeStr,
    homeGlyph,
    toHome,
    satsToHome,
    fiatToSats,
    satsOrUnknown,
  ]);

  // Keep operational eligibility/order (Move defaults) unchanged.
  const rails = useMemo(
    () => homeRails.filter((rail) => rail.key !== "onchain" || onchainActive),
    [homeRails, onchainActive],
  );
  const overviewGroups = homeOverviewGroups({
    bitcoinHome: arkadeSats + onchainSats === 0 ? 0 : satsToHome(arkadeSats + onchainSats),
    walletHome: walletBalance === null ? null : toHome(walletBalance, "EUR"),
    dollarHome: usdcBalance === null ? null : toHome(usdcBalance, "USD"),
    // The card's figure is unknown until the first status read lands: a pending
    // read used to add a hard 0 to the total, so a funded account read 0,00 €.
    wirexHome: wirex.loading
      ? null
      : !wirex.isApproved
        ? 0
        : balances.cardBalanceEur === null
          ? null
          : toHome(balances.cardBalanceEur, "EUR"),
  });
  const overviewLabels = {
    bitcoin: t("screen.HomeScreen.railBitcoin"),
    cash: t("screen.HomeScreen.groupCash"),
    banking: t("screen.HomeScreen.groupCardBanking"),
  };
  // Which stable a Move from Cash spends: with money in one, that one; else the
  // main one.
  const cashOnly: "wallet" | "dollar" =
    walletEur > 0 ? "wallet" : (usdcBalance ?? 0) > 0 ? "dollar" : cardSettleWalletRail(heldFiat);
  const cashRail: "wallet" | "dollar" = cashOnly;
  const overviewImages = { bitcoin: BTC_LOGO, cash: EUR_FLAG, banking: VISA_LOGO };
  // The total counts what is known: a source that cannot be read is left out
  // rather than turning the whole balance into a dash. The card counts once it
  // is active (it reads 0 before), as home.html draws it.
  const totalHome = sumAvailable(overviewGroups.map((group) => group.amountHome));
  const total = formatFiat(totalHome, home, { style: "glyph" });
  // Balances in bitcoin (Settings, display currency "Bitcoin"; Lennard, 24 Nov
  // 2026): every home figure is written in sats. Otherwise the total keeps the
  // display currency with the whole balance in sats under it, as Muun does it
  // the other way round.
  const inBitcoin = useBalanceInBitcoin();
  const totalSats = totalHome === null ? null : fiatToSats(totalHome, home);
  const unitGlyph = (homeValue: number | null) =>
    inBitcoin
      ? homeValue === null
        ? UNKNOWN_FIGURE
        : satsOrUnknown(fiatToSats(homeValue, home), true)
      : homeGlyph(homeValue);

  // The transfer sheet is opened with the balance that pays (a send, a scan,
  // Send again); that decision lives and dies with the sheet.
  const sendTokenRail = walletSend.sendToWalletRail ?? cashRail;

  // ── The one send flow ──────────────────────────────────────────────────
  // Balances a send can be paid from, in the order a tie is broken.
  // One cash currency: the one set in Settings. The other stable is not a
  // balance to pay from; money held in it is offered back as found money.
  const mainCash = cardSettleWalletRail(heldFiat);
  const otherCash: "wallet" | "dollar" = mainCash === "wallet" ? "dollar" : "wallet";
  // The balances that can move sats to Bitcoin Lightning for an invoice the
  // Lightning balance cannot pay, in the order offered: Bitcoin first (no
  // exchange), then the cash balance in sats at the current price (#1709).
  const mainCashHeld = mainCash === "wallet" ? walletBalance : usdcBalance;
  const mainCashSats =
    mainCashHeld === null ? null : fiatToSats(mainCashHeld, mainCash === "wallet" ? "EUR" : "USD");
  const lightningTopUpSources: LightningTopUpSource[] = [
    ...(onchainActive ? [{ key: "onchain" as const, maxSats: sendOnchainTopUpSats }] : []),
    { key: mainCash, maxSats: mainCashSats },
  ];
  // A wallet nobody chose a cash currency for keeps paying from both stables,
  // as before the setting: its other stable is never swapped away, so it
  // must stay spendable.
  const sendBalances = useMemo(
    () =>
      SEND_BALANCES.filter(
        (balance) =>
          (balance !== "onchain" || onchainActive) && (!heldChosen || balance !== otherCash),
      ),
    [onchainActive, otherCash, heldChosen],
  );
  const sendHeld: Record<SendBalance, number> = {
    wallet: walletEur,
    dollar: usdcBalance ?? 0,
    arkade: arkadeSats,
    onchain: onchainActive ? onchainSats : 0,
  };
  // What each balance holds, as "Pay from" writes it: "€ 100.00", "₿ 318 000 · € 299.86".
  const satsWithHome = (sats: number) =>
    `${satsGlyph(sats)} \u00b7 ${formatFiat(satsToHome(sats), home, { style: "glyph" })}`;
  // The same balances largest first, in the display currency (#1728): the
  // pickers list them so, and with no card to start from a send opens on the
  // largest that can pay. A balance with no rate yet keeps its place at the end.
  const sendHome: Record<SendBalance, number | null> = {
    wallet: toHome(sendHeld.wallet, "EUR"),
    dollar: toHome(sendHeld.dollar, "USD"),
    arkade: sendHeld.arkade === 0 ? 0 : satsToHome(sendHeld.arkade),
    onchain: sendHeld.onchain === 0 ? 0 : satsToHome(sendHeld.onchain),
  };
  const sendBalancesByValue = sortByValueDescending(sendBalances, (balance) => sendHome[balance]);
  const sendBalanceLook: Record<
    SendBalance,
    { label: string; image: ImageSourcePropType; held: string }
  > = {
    wallet: {
      label: t("screen.HomeScreen.railEuro"),
      image: EUR_FLAG,
      held: heldGlyph(walletEur, "EUR"),
    },
    dollar: {
      label: t("screen.HomeScreen.railDollar"),
      image: USD_FLAG,
      held: heldGlyph(usdcBalance ?? 0, "USD"),
    },
    arkade: {
      label: t("screen.HomeScreen.railBitcoinLightning"),
      image: BTC_LOGO,
      held: satsWithHome(arkadeSats),
    },
    onchain: {
      label: t("screen.HomeScreen.railBitcoin"),
      image: BTC_LOGO,
      held: satsWithHome(onchainSats),
    },
  };
  // Only the balances that can pay this recipient; the rest are not offered.
  const sendBalanceOptions = (recipient: SendRecipient): SendBalanceOption[] =>
    sendBalancesByValue
      .filter((balance) => recipientRoute(balance, recipient) !== null)
      .map((balance) => ({
        key: balance,
        label: sendBalanceLook[balance].label,
        sublabel: sendBalanceLook[balance].held,
        image: sendBalanceLook[balance].image,
      }));

  // `keepScanner`: a review over the scanner was closed, back to the camera.
  const closeBtcSend = (keepScanner?: boolean) => {
    setSend(null);
    setBtcSendSource(null);
    setBtcSendPrefill(undefined);
    setBtcSendAmountSats(undefined);
    if (btcOverScanner) {
      setBtcOverScanner(false);
      if (keepScanner !== true) closeScanner();
    }
  };
  const closeWalletSend = () => {
    setSend(null);
    walletSend.setIsSendToWalletVisible(false);
    walletSend.setSendToWalletRail(null);
  };
  // An amount screen's Back: the recipient step opens on top, then the amount
  // screen closes underneath once the step has slid in (no flash of the home).
  const backToRecipientStep = (closeAmount: () => void) => {
    setRecipientPrefill(null);
    setRecipientSheetOpen(true);
    setTimeout(closeAmount, SEND_SCREEN_HANDOVER_MS);
  };

  // The amount screen that pays `recipient` from `balance`: the transfer sheet,
  // the Bitcoin send, or the Move card when it swaps on the way.
  const openSend = (recipient: SendRecipient, balance: SendBalance): boolean => {
    const route = recipientRoute(balance, recipient);
    if (!route) return false;
    openedSendRef.current = route.kind === "bitcoin-direct" ? "bitcoin" : "other";
    setSend({ recipient, balance });
    if (route.kind === "evm-direct") {
      if (isBitcoinBalance(balance)) return false;
      return walletSend.open({
        address: route.address,
        amount: recipient.amountStable ?? null,
        rail: balance,
      });
    }
    if (route.kind === "bitcoin-direct") {
      if (!isBitcoinBalance(balance)) return false;
      setBtcSendPrefill(route.target);
      setBtcSendAmountSats(recipient.amountSats);
      setBtcSendSource(balance);
      return true;
    }
    // Paid in a currency the recipient has no address for: swapped on the way,
    // into Bitcoin (to an onchain address), or into the stable they asked for
    // (else the main currency).
    // An address on another network is paid in that network's stable (#1783).
    const settleAsset = route.kind === "swap-to-stable" ? route.settleAsset : undefined;
    const fiat: "EUR" | "USD" | null =
      route.kind !== "swap-to-stable"
        ? null
        : settleAsset
          ? settleAsset.startsWith("EUR")
            ? "EUR"
            : "USD"
          : route.asset === "USDC" || (route.asset === null && heldFiat === "USD")
            ? "USD"
            : "EUR";
    // A request that names its amount is received exactly, whatever pays it.
    const requested = Number(fiat === null ? recipient.amountSats : recipient.amountStable);
    setSendSwap({
      recipient,
      address: route.address,
      ...(Number.isFinite(requested) && requested > 0 ? { exactReceive: requested } : {}),
      fiat,
      asset:
        fiat === null
          ? BTC_ONCHAIN_ASSET
          : (settleAsset ?? (fiat === "USD" ? USDC_BASE_TOKEN.asset : EURC_BASE_TOKEN.asset)),
    });
    setMoveLock("to");
    setMoveSources(null);
    setMovePreset(undefined);
    setMoveExactReceive(undefined);
    setCashSwitch(null);
    setMoveCardFirst(null);
    setSwapFrom(balance);
    setSwapTo(SEND_RECIPIENT_RAIL as RailKey);
    setSwapVisible(true);
    return true;
  };

  // An address that belongs to a saved contact is that person.
  const nameSendRecipient = (input: SendRecipient): SendRecipient => {
    if (input.person) return input;
    // A code naming its token, network or amount keeps exactly its addresses.
    const exact = Boolean(
      input.amountSats || input.amountStable || input.destinations.some(namesEvmNetwork),
    );
    return {
      ...recipientFromDestinations(sendContacts, input.destinations, exact),
      ...(input.amountSats ? { amountSats: input.amountSats } : {}),
      ...(input.amountStable ? { amountStable: input.amountStable } : {}),
      ...(input.assumedBase ? { assumedBase: input.assumedBase } : {}),
    };
  };

  // The recipient a send pays (#1783): a plain 0x... as the Nuri user it
  // belongs to, otherwise on Base with a warning (#2173). A message when the
  // lookup fails. The recipient step runs the same check itself before routeSend.
  const checkSendRecipient = async (input: SendRecipient): Promise<SendRecipient | string> => {
    try {
      return await checkEvmRecipient(nameSendRecipient(input), evmRecipientLookup(sendContacts));
    } catch {
      return t("screen.WalletSendStablecoinModal.lookupFailed");
    }
  };

  // Any recipient, from anywhere (recipient step, scan, contact, Send again):
  // the balance it starts on is the card Send was pressed on when that can pay.
  // Plain 0x... recipients go through checkSendRecipient first.
  const routeSend = (
    input: SendRecipient,
    started: readonly SendBalance[] = sendStartRef.current,
  ): boolean => {
    sendStartRef.current = [];
    const recipient = nameSendRecipient(input);
    const balance = defaultSendBalance({
      recipient,
      order: sendBalancesByValue,
      held: sendHeld,
      started,
    });
    return balance ? openSend(recipient, balance) : false;
  };

  // The amount screen a balance switch is about to close underneath the new one.
  const sendHandoverRef = useRef<{
    screen: "wallet" | "bitcoin" | "move";
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const closeSendScreen = (screen: "wallet" | "bitcoin" | "move") => {
    if (screen === "wallet") walletSend.setIsSendToWalletVisible(false);
    else if (screen === "move") setSwapVisible(false);
    else {
      setBtcSendPrefill(undefined);
      setBtcSendAmountSats(undefined);
      setBtcSendSource(null);
    }
  };

  // The attempt that saves a recipient the user named. The token rides on the
  // recipient, so a balance switch keeps the attempt.
  const saveToken = send?.recipient.saveToken;
  const saveContactOffer =
    send?.recipient.saveName && saveToken != null ? { token: saveToken } : null;
  // A send reported success with the attempt it was confirmed with: that
  // attempt's named recipient becomes a contact. A
  // payment opened any other way (eSIM invoice, scan, Send again) reports no
  // token and saves nothing.
  const saveSentContact = (token: number | undefined) => {
    const pending = saveSlotRef.current.take(token);
    if (pending) void saveSentRecipient(pending.book, pending.recipient);
  };

  // For callbacks handed to other screens: always the current routeSend.
  const routeSendRef = useRef(routeSend);
  routeSendRef.current = routeSend;
  const checkSendRecipientRef = useRef(checkSendRecipient);
  checkSendRecipientRef.current = checkSendRecipient;
  // A "Bitcoin or Cash" pick from the Address book (#1891): the amount screen
  // opens on that kind's balance, not on whichever one happens to be funded.
  const sendInCategory = (recipient: SendRecipient, category: PayCategory): boolean => {
    sendStartRef.current = [];
    const balance = categorySendBalance({
      category,
      recipient,
      held: sendHeld,
      main: cardSettleWalletRail(heldFiat),
    });
    return balance ? openSend(recipient, balance) : false;
  };
  const sendInCategoryRef = useRef(sendInCategory);
  sendInCategoryRef.current = sendInCategory;

  // A payment link opened in the app (`nuri://pay/@name`, or `/?pay=@name` when
  // the installed PWA is handed the same link): the confirm screen for that
  // person, with the link's figure pinned when it names one, opened on the
  // balance whose money lands in the link's currency. The link is queued while
  // the app boots (sign-in, passkey, lock), so it is drained by the first home
  // that can show it rather than lost before there is a listener.
  //
  // Exactly one delivery per link: the queue is the only source, so a link that
  // arrives while this home is up is queued and then drained by the same code
  // that drains a boot-time one. A remount (a language change remounts this
  // screen) therefore finds nothing left to reopen.
  const payIntentContactsRef = useRef(sendContacts);
  payIntentContactsRef.current = sendContacts;
  // Fences each link's lookup: a superseded or dismissed one may not open.
  const payIntentGateRef = useRef(new PayIntentGate());
  const runPayIntent = useCallback(async (intent: PayIntent) => {
    const token = payIntentGateRef.current.begin();
    let recipient: SendRecipient | null = null;
    try {
      recipient = await evmRecipientLookup(payIntentContactsRef.current).nuriUser(intent.username);
    } catch {
      // A directory outage is not a payee: nothing opens, the payer can retry.
      return;
    }
    if (!recipient || !payIntentGateRef.current.isCurrent(token)) return;
    // The link's currency and network narrow the destination, and a rail this
    // person does not have refuses the intent rather than paying something else.
    const pinned = payIntentRecipient(recipient, intent);
    if (!pinned) return;
    routeSendRef.current(pinned, payIntentBalances(intent));
  }, []);
  const runPayIntentRef = useRef(runPayIntent);
  runPayIntentRef.current = runPayIntent;
  useEffect(() => {
    // Both paths take the queue: a live link is queued before its event is
    // emitted, so draining here (never the event payload) consumes it once.
    const drain = () => {
      const queued = takePayIntent();
      if (queued) void runPayIntentRef.current(queued);
    };
    drain();
    const off = EventBus.on("pay:intent", drain);
    // A close-all reset (biometric lock, factory reset, a deep link taking over)
    // closes every screen without unmounting this home: a link whose lookup is
    // still in flight belonged to the screen that just closed.
    const offReset = fencePayIntentResets(payIntentGateRef.current, (event, listener) =>
      EventBus.on(event, listener),
    );
    return () => {
      off();
      offReset();
      // This home is gone: an answer still in flight must not open a screen.
      payIntentGateRef.current.invalidate();
    };
  }, []);

  // Another balance picked on an amount screen: that balance's screen opens on
  // top, and the one it replaces closes underneath once it is covered. The
  // same screen just changes balance.
  const switchSendBalance = (balance: SendBalance) => {
    const current = send;
    if (!current || current.balance === balance) return;
    const before = sendScreenOf(current.balance, current.recipient);
    if (!openSend(current.recipient, balance)) return;
    const after = sendScreenOf(balance, current.recipient);
    // A switch inside the previous one's handover: its pending close is
    // settled now, and never closes the screen that is opening.
    const pending = sendHandoverRef.current;
    if (pending) {
      clearTimeout(pending.timer);
      sendHandoverRef.current = null;
      if (pending.screen !== after) closeSendScreen(pending.screen);
    }
    if (before === after) return;
    const timer = setTimeout(() => {
      sendHandoverRef.current = null;
      closeSendScreen(before);
    }, SEND_SCREEN_HANDOVER_MS);
    sendHandoverRef.current = { screen: before, timer };
  };

  // A scanned recipient: the amount screen opens over the scanner, which then
  // closes underneath it.
  // The recipient, or how to find it (a scanned ENS name): every wait runs in
  // the scanner session the scan started in, so a scan whose scanner closed or
  // reopened meanwhile routes nothing (lib/send/scannedSend).
  const sendScanned = async (
    input: SendRecipient | (() => Promise<SendRecipient | string>),
    started?: readonly SendBalance[],
  ): Promise<string | undefined | typeof SCAN_STAYS_OPEN> => {
    const from = started ?? sendStartRef.current;
    let overScanner = false;
    const result = await scannedSend(input, {
      session: () => scanSessionRef.current,
      check: checkSendRecipient,
      route: (recipient) => {
        // Scanned from the recipient step, an address no one has yet: back to
        // the step on its Bitcoin wallet form, so it can be named first.
        const address = scanFromSend ? nameableScan(recipient) : null;
        if (!address) {
          const opened = routeSend(recipient, from);
          // Everything is given and Bitcoin pays it: straight to its review.
          overScanner =
            opened &&
            openedSendRef.current === "bitcoin" &&
            isCompleteInvoice(
              recipient.destinations.map((d) => d.raw),
              Date.now(),
            );
          return opened;
        }
        setRecipientPrefill(address);
        setRecipientSheetOpen(true);
        return true;
      },
    });
    if (result.kind === "stale") return undefined;
    if (result.kind === "refused") return result.message;
    if (result.kind === "unroutable") return t("screen.HomeScreen.scanNothingToSend");
    if (overScanner) {
      setBtcOverScanner(true);
      return SCAN_STAYS_OPEN;
    }
    setTimeout(closeScanner, SEND_SCREEN_HANDOVER_MS);
    return undefined;
  };

  // A wallet nobody chose a cash currency for takes the stable it already
  // holds most of, once, and keeps it (never the display currency, which is
  // purely display; Lennard, 26 Nov 2026). Only once both balances and the
  // rate between them are known, and after the relays answered, so a choice
  // made on another device wins first.
  useEffect(() => {
    if (!heldSynced || !heldCurrencyService.needsDefault()) return;
    const pick = defaultHeldCurrency({
      euro: walletBalance,
      dollar: usdcBalance === null ? null : convertFiat(usdcBalance, "USD", "EUR", fxRates),
    });
    if (pick) void heldCurrencyService.adoptDefault(pick);
  }, [heldSynced, walletBalance, usdcBalance, fxRates]);

  const otherCashReading = otherCash === "wallet" ? walletBalance : usdcBalance;

  // Money on the card in the currency it does not settle in. It cannot be
  // spent through the card's one currency, so it is offered back as found
  // money, whatever the amount: withdrawn to the wallet holding that currency.
  // The app no longer swaps it through Wirex FX, which took the payment and
  // then refused to run the swap.
  const cardOtherFiat: FiatCode = heldFiat === "USD" ? "EUR" : "USD";
  const cardOtherReading = cardActive ? wirex.balancesByFiat?.[cardOtherFiat] : undefined;

  const cardOtherHeld = foundMoneyAmount(cardOtherReading) ?? 0;
  // Opened from its row on the Visa & Banking card, never by itself (#2194).
  const [cardFoundVisible, setCardFoundVisible] = useState(false);
  // The amount a withdrawal already ran for (or may have run for, when its
  // outcome is unconfirmed): not offered again until the balance reads differently,
  // so the same money is never withdrawn twice.
  const cardFoundKey = `${cardOtherFiat}:${cardOtherHeld}`;
  const [cardFoundClaimed, setCardFoundClaimed] = useState<string | null>(null);
  // A withdrawal still running holds the claim whatever the balance reads, so a
  // balance change mid-approval cannot start a second one.
  const [cardFoundRunning, setCardFoundRunning] = useState(false);
  const cardFoundClaimable =
    cardOtherHeld > 0 && !cardFoundRunning && cardFoundClaimed !== cardFoundKey;
  // Once the card reads zero in the claimed currency the money has left: the
  // same amount arriving later is new money, claimable again.
  useEffect(() => {
    if (!cardFoundClaimed || !cardActive) return;
    const fiat = cardFoundClaimed.split(":")[0] as FiatCode;
    if (wirex.balancesByFiat?.[fiat] === 0) setCardFoundClaimed(null);
  }, [cardFoundClaimed, cardActive, wirex.balancesByFiat]);

  // The Move sheet lists the card ONCE, as "Visa", in its settlement currency:
  // the user's main currency. Anything sent to it is a swap into that currency
  // (or a plain transfer from the wallet already holding it), and what it pays
  // out is that currency. Money on the card in the other currency is offered
  // back as found money.
  const moveRails: Rail[] = useMemo(() => {
    // Null until a /wallet read establishes it. The total on its own says
    // NOTHING about the split, so the settlement balance may not be stated from it.
    const byFiat = cardActive ? wirex.balancesByFiat : null;
    const held = byFiat ? (byFiat[heldFiat] ?? 0) : null;
    const heldSats = held === null ? null : fiatToSats(held, heldFiat);
    return rails.flatMap((rail): Rail[] => {
      if (rail.key === "onchain" && moveReservesOnchainFee(swapFrom, swapTo)) {
        const available = onchainToArkadeAvailableSats;
        return [
          {
            ...rail,
            available,
            amount: available === null ? UNKNOWN_FIGURE : satsStr(available),
            converted: available === null ? UNKNOWN_FIGURE : homeStr(satsToHome(available)),
          },
        ];
      }
      if (
        rail.key === "arkade" &&
        moveReservesArkadeChange(swapFrom, swapTo) &&
        moveArkMinSats !== null &&
        rail.available != null
      ) {
        // Unknown floor: the raw balance, and the send re-reads it and refuses.
        const available = arkadeSendableSats(rail.available, moveArkMinSats) ?? rail.available;
        return [
          {
            ...rail,
            available,
            amount: satsStr(available),
            converted: homeStr(satsToHome(available)),
          },
        ];
      }
      if (!isCardRail(rail.key)) return [rail];
      // The IBAN spends the same Wirex money the card states; listing both on
      // the Move sheet showed one balance as two.
      if (rail.key === "iban") return [];
      return [
        {
          ...rail,
          available: held,
          amount: held === null ? UNKNOWN_FIGURE : heldStr(held, heldFiat),
          converted: satsOrUnknown(heldSats),
          listFigure: held === null ? UNKNOWN_FIGURE : heldList(held, heldFiat),
          homeValue: held,
          glyph:
            held === null
              ? { amount: UNKNOWN_FIGURE, converted: UNKNOWN_FIGURE }
              : { amount: heldGlyph(held, heldFiat), converted: satsOrUnknown(heldSats, true) },
        },
      ];
    });
  }, [
    rails,
    heldFiat,
    swapFrom,
    swapTo,
    onchainToArkadeAvailableSats,
    moveArkMinSats,
    cardActive,
    wirex.balancesByFiat,
    satsStr,
    heldStr,
    heldGlyph,
    heldList,
    homeStr,
    satsToHome,
    fiatToSats,
    satsOrUnknown,
  ]);

  // The partner account (Visa & Banking): its figure on the Bank & card card
  // and page. Bitcoin and Cash are rows in the wallet block.
  const carouselRails = overviewGroups
    .filter((group) => group.key === "banking")
    .map((group) => ({
      key: group.rail as RailKey,
      label: overviewLabels[group.key],
      image: overviewImages[group.key],
      images: [VISA_LOGO],
      accent: "neutral" as const,
      amount: overviewFigure(group.amountHome, home),
      homeValue: group.amountHome,
    })) satisfies { key: RailKey; accent: Accent }[];

  // Activation CTA gate: the rails are "inactive" until the card is actually
  // USABLE — `isApproved` alone flips true the moment Sumsub approves, while
  // card/balance/smart-account provision moments later. In that window the
  // visa/iban rows must not offer Move/Send on an account with no figures yet
  // (and an abandoned KYC never reaches approved at all).
  // One rule decides what activating Wirex still needs, for these rows and for
  // the Settings verification row alike.
  const wirexActivationInput = {
    loading: wirex.loading,
    isApproved: wirex.isApproved,
    isRejected: wirex.isRejected,
    verificationStatus: wirex.verificationStatus,
    cardReady: cardActive,
    awaitingReplacementCard: isAwaitingReplacementCard(wirex),
  };
  const wirexActivation = wirexActivationStep(wirexActivationInput);
  const wirexRailsNeedActivation = wirexActivation !== "ready";

  // Funds the server has classified as sweep_ready but that no sweep has moved
  // yet. The sweep is client-only and runs from the unlock modal alone, so a
  // modal that was dismissed (or never opened) leaves nothing on screen saying
  // sats are waiting. This row is that surface, and tapping it reopens the modal.
  const cardFoundExtra = cardFoundClaimable ? (
    <List>
      <ListAction
        accessibilityLabel={t("screen.SweepClaimSheet.title")}
        onPress={() => setCardFoundVisible(true)}
      >
        <ListActionLeadingAvatar source={cardOtherFiat === "USD" ? USD_FLAG : EUR_FLAG} />
        <ListActionText>{t("screen.SweepClaimSheet.title")}</ListActionText>
        <ListActionTextMuted>{heldList(cardOtherHeld, cardOtherFiat)}</ListActionTextMuted>
        <ListActionTrailIcon name="chevron-right" />
      </ListAction>
    </List>
  ) : null;

  const pendingSweepExtra =
    // Bitcoin has no page of its own: the row sits on the home.
    unlockState.boardingSweepReadyCount > 0 ? (
      <List>
        <ListAction
          accessibilityLabel={t("screen.AssetScreen.pendingSweepA11yLabel", {
            amount: groupCount(unlockState.boardingSweepReadySats),
          })}
          onPress={() => emitArkadeOpenUnlockWallet("home_pending_sweep_row")}
        >
          <ListActionLeadingAvatar name="spinner" variant="outline" />
          <ListActionText>{t("screen.AssetScreen.pendingSweepLabel")}</ListActionText>
          <ListActionTextMuted>{t("screen.AssetScreen.pendingSweepStatus")}</ListActionTextMuted>
          <ListActionTrailingText>
            {`${groupCount(unlockState.boardingSweepReadySats)} sats`}
          </ListActionTrailingText>
          <ListActionTrailIcon name="chevron-right" />
        </ListAction>
      </List>
    ) : null;

  // The Lightning balance's address is made when the bitcoin receive screen
  // opens without one: the startup hydrate was the only other attempt, and a
  // failed wallet init left the screen empty until the app restarted. No
  // biometrics.
  useEffect(() => {
    if (receiveScreen === "bitcoin" && !addressSnapshot.currentAddress) {
      void walletService.generateNewAddress();
    }
  }, [receiveScreen, addressSnapshot.currentAddress]);
  // The payment link everyone can open (the one Settings shows).
  // The pay page has its own address (pay.nuri.com, #2020), on web too.
  const receivePayLink = username ? payLinkUrl(PAY_LINK_ORIGIN, username) : null;
  // Back on a receive screen: its menu opens on top, then the screen closes.
  const backToReceiveMenu = () => {
    setHomeMenu("receive");
    setTimeout(() => setReceiveScreen(null), SEND_SCREEN_HANDOVER_MS);
  };
  const openReceiveScreen = (screen: "bitcoin" | "link" | "bank") => {
    setReceiveScreen(screen);
    setTimeout(() => setHomeMenu(null), SEND_SCREEN_HANDOVER_MS);
  };

  // The Wirex faces have nothing to show before there is an account, so they
  // start the signup instead of opening an empty detail screen. An account that
  // EXISTS but is still in verification resumes that verification — restarting
  // signup would ask for an email it already has and drop the Sumsub session.
  // Same dead end for an APPROVED account whose products never provisioned
  // (e.g. the SDD mandate is still open, caps NotFulfilled): the email is
  // pinned server-side, so a fresh signup answers `wirex_account_email_mismatch`
  // and the user has no way in. The permalink is server-driven and serves
  // exactly the step the account still owes.
  const wirexPendingVerification = wirexActivation === "resume";
  const openRailRow = useCallback(
    (key: RailKey) => {
      if ((key === "iban" || key === "visa") && wirexRailsNeedActivation) {
        if (wirexPendingVerification) void onboarding.continueVerification();
        else onboarding.start();
        return;
      }
      // One screen now: the card's own place is the Bank & card page.
      if (key === "iban" || key === "visa" || key === "visaUsd") setBankPageOpen(true);
    },
    [
      wirexRailsNeedActivation,
      wirexPendingVerification,
      onboarding.start,
      onboarding.continueVerification,
    ],
  );

  // Deep links and notification taps name a rail, not a screen — this is the
  // only way in, so there is no second navigation path to keep in sync.
  useEffect(() => {
    // A cold start resolved its link before this screen existed, so the request
    // was parked; drain it on mount before listening for live ones.
    const parked = takePendingHomeRail();
    if (parked) openRailRow(parked);
    return EventBus.on<RailKey>(HOME_OPEN_RAIL_EVENT, (key) => {
      if (key) openRailRow(key);
    });
  }, [openRailRow]);

  // The app-wide reset (biometric lock, factory reset, a deep link taking over)
  // must leave nothing open — a details sheet holding card secrets least of all.
  useEffect(
    () =>
      EventBus.on("ui:resetMainScreens", () => {
        try {
          lifecycle.closeAll();
          cancelMoveHandoff();
          closeSettings();
          setAddressBookOpen(false);
          setEsimOpen(false);
          setReceiveScreen(null);
          setHistoryRail(null);
          setScanVisible(false);
          setBtcOverScanner(false);
          setSwapVisible(false);
          setHomeMenu(null);
          setRecipientSheetOpen(false);
          setSend(null);
          setBtcSendSource(null);
          setBtcSendPrefill(undefined);
          setSweepResult(null);
          setCardFoundVisible(false);
          setBankPageOpen(false);
          // A link parked for a home that never opened it must not fire after the
          // takeover that just asked everything to close.
          clearPendingHomeRail();
          wirexSend.closeRecipient();
          wirexSend.setAmountVisible(false);
          // The wallet's own sheets hold a recipient and an amount, and the
          // onboarding holds the account email — it was
          // still on screen after the takeover that asked everything to close.
          walletSend.closeAll();
          onboarding.cancel();
          cardPayout.closeAll();
          // A takeover (lock, reset, sign-out) ends every armed attempt.
          saveSlotRef.current.clear();
          ukPayout.closeAll();
        } catch {}
      }),
    [
      lifecycle.closeAll,
      cancelMoveHandoff,
      wirexSend.closeRecipient,
      wirexSend.setAmountVisible,
      walletSend.closeAll,
      onboarding.cancel,
      cardPayout.closeAll,
      ukPayout.closeAll,
    ],
  );

  const retryArkadeAddress = useCallback(() => {
    void walletService.generateNewAddress();
  }, []);

  // Card details fetch the card's secrets as the sheet opens (a frozen card
  // shows the unfreeze hint instead); bank details open without fetching.
  const openCardDetails = useCallback(() => {
    const cardId = wirex.card?.id ?? null;
    if (
      !cardId ||
      !mayRevealCardSecrets(wirex.isAccountBlocked, cardId) ||
      wirex.isFrozen === true
    ) {
      return reveal.open("card");
    }
    // This is the user's tap: on web the passkey step-up has to start here,
    // inside the gesture, or the browser refuses it (#1448). No-op on native.
    startCardRevealFromTap();
    return void reveal.reveal({ id: cardId });
  }, [reveal.open, reveal.reveal, wirex.card?.id, wirex.isAccountBlocked, wirex.isFrozen]);
  const openBankDetails = useCallback(() => reveal.open("bank"), [reveal.open]);

  // A support deep link (`show-iban` / `show-card-number`) parks its target and
  // this drains it once the matching Wirex data exists. App opens the rail's
  // asset screen first, so the sheet lands on top of the right one.
  useCardDetailDeepLink({
    bankReady: isWirexBankReady(wirex),
    cardId: lifecycle.activeCard?.id ?? null,
    cardFrozen: lifecycle.activeCard?.isFrozen === true,
    openDetails: reveal.open,
    revealCard: lifecycle.revealCard,
  });

  // Tap on a bank-rail activity row → send to that counterparty again: the
  // recipient screen opens with IBAN + name prefilled (reference stays empty),
  // then the normal amount/confirm flow follows.
  const handleSendAgain = useCallback(
    (counterparty: WirexBankCounterparty) => {
      const nameParts = counterparty.name.trim().split(/\s+/);
      setHistoryRail(null);
      wirexSend.startSepaTo({
        iban: counterparty.iban,
        bic: counterparty.bic,
        firstName: nameParts[0] ?? "",
        lastName: nameParts.slice(1).join(" "),
      });
    },
    [wirexSend.startSepaTo],
  );

  // Send again on a Cash activity row: the send opens on that address, paid
  // from the currency of the list it was in. Nothing is sent until confirmed.
  const sendAgainFromCash = useCallback(
    (address: string) => {
      const rail = historyRail === "dollar" ? "dollar" : "wallet";
      setHistoryRail(null);
      // A Cash row is a Base transfer: the network is known.
      routeSendRef.current({ destinations: [baseDestination(address)], person: null }, [rail]);
    },
    [historyRail],
  );

  // Paying a saved contact: close Address book and Settings, then hand the
  // destination to the flow a scan of it would open. Nothing new is sent here.
  const payFromAddressBook = useCallback(
    async (
      route: Exclude<SendRoute, { kind: "unsupported" }>,
      destination: Destination,
      contact: Contact,
    ): Promise<string | undefined> => {
      // Same gate as a scanned IBAN: without a ready Wirex bank account the
      // transfer would reach its confirmation with no account to debit.
      if ((route.kind === "sepa" || route.kind === "card") && !wirexBankReady) {
        return t("screen.HomeScreen.scanBankUnavailable");
      }
      // Checked before anything closes: a refused handoff keeps the contact open.
      if (route.kind === "evm" && !isValidEvmAddress(route.address)) {
        return t("screen.AddressBook.invalidAddress");
      }
      // The contact is the recipient, with every address they have: the same
      // checked send as any other, on the balance that pays them best.
      let recipient: SendRecipient | null = null;
      if (route.kind === "bitcoin" || route.kind === "evm" || route.kind === "evm-network") {
        const parsed = route.kind === "bitcoin" ? parseRecipientInput(route.target) : null;
        const destinations =
          route.kind === "evm-network"
            ? [namedEvmDestination(route.address, route.network)]
            : route.kind === "evm"
              ? [
                  destination.type === "crypto" && destination.network === "evm"
                    ? evmDestination(route.address)
                    : baseDestination(route.address),
                ]
              : parsed?.kind === "destinations"
                ? parsed.destinations
                : [];
        if (destinations.length === 0) return undefined;
        const person = contact.nuriUsername
          ? { name: contact.label, nuriUsername: contact.nuriUsername }
          : null;
        const checked = await checkSendRecipientRef.current({ destinations, person });
        // Address book closed meanwhile: nothing opens.
        if (!addressBookOpenRef.current) return undefined;
        if (typeof checked === "string") return checked;
        recipient = checked;
      }
      setAddressBookOpen(false);
      closeSettings();
      setTimeout(() => {
        switch (route.kind) {
          case "bitcoin":
          case "evm":
          case "evm-network":
            if (recipient) routeSendRef.current(recipient, []);
            return;
          case "sepa": {
            const parts = route.holder.trim() ? route.holder.trim().split(/\s+/) : [];
            wirexSend.startSepaTo({
              iban: route.iban,
              bic: route.bic,
              firstName: parts[0] ?? "",
              lastName: parts.slice(1).join(" "),
            });
            return;
          }
          case "card":
            cardPayout.startWith({ name: route.holder, number: route.number });
            return;
        }
      }, MODAL_HANDOFF_DELAY_MS);
      return undefined;
    },
    [wirexBankReady, wirexSend.startSepaTo, cardPayout.startWith],
  );

  // Paying a Nuri user in Bitcoin or Cash (#1891): their addresses of that
  // kind as one recipient, so the send picks the one the paying balance fits,
  // starting on that kind's balances. Nothing is sent here.
  const payCategoryFromAddressBook = useCallback(
    async (
      contact: Contact,
      category: PayCategory,
      destinations: Destination[],
    ): Promise<string | undefined> => {
      const person = contact.nuriUsername
        ? { name: contact.label, nuriUsername: contact.nuriUsername }
        : null;
      const checked = await checkSendRecipientRef.current({ destinations, person });
      // Address book closed meanwhile: nothing opens.
      if (!addressBookOpenRef.current) return undefined;
      if (typeof checked === "string") return checked;
      // The check reads a Nuri user's addresses again, all kinds: only the
      // picked one is paid, whichever balance pays it.
      const recipient: SendRecipient = {
        ...checked,
        destinations: checked.destinations.filter((d) => payCategoryOf(d) === category),
      };
      if (recipient.destinations.length === 0) return t("screen.AddressBook.nuriLookup_failed");
      setAddressBookOpen(false);
      closeSettings();
      setTimeout(() => sendInCategoryRef.current(recipient, category), MODAL_HANDOFF_DELAY_MS);
      return undefined;
    },
    [],
  );

  // Send again on a row of a contact's history (#1793): close Address book and
  // Settings, then the same send that row's Send again opens in the activity.
  const sendAgainFromContact = useCallback((run: () => void) => {
    setAddressBookOpen(false);
    closeSettings();
    setTimeout(run, MODAL_HANDOFF_DELAY_MS);
  }, []);
  const sendAgainCashFromContact = useCallback(
    (address: string, rail: "wallet" | "dollar") =>
      sendAgainFromContact(() =>
        routeSendRef.current({ destinations: [baseDestination(address)], person: null }, [rail]),
      ),
    [sendAgainFromContact],
  );
  const sendAgainBankFromContact = useCallback(
    (counterparty: WirexBankCounterparty) =>
      sendAgainFromContact(() => handleSendAgain(counterparty)),
    [sendAgainFromContact, handleSendAgain],
  );

  // The wallet's one history on All balances: every Cash, Bitcoin and bank
  // payment, read the way a contact's page reads them (never a prompt), pending
  // first, then newest. Read on open and when a payment refreshes the lists.
  // Money in flight shows as pending rows, from the same list the
  // in-progress spinner reads (#2129); a pending swap opens its live detail.
  const [historyOrderId, setHistoryOrderId] = useState<string | null>(null);
  const walletActivity = useContactActivity(true, true, {
    inFlight: moneyInFlight,
    onOpenOrder: setHistoryOrderId,
    onSendAgainCash: (address, rail) => {
      setActivityOpen(false);
      routeSendRef.current({ destinations: [baseDestination(address)], person: null }, [rail]);
    },
    onSendAgainBank: (counterparty) => {
      setActivityOpen(false);
      handleSendAgain(counterparty);
    },
  });
  // Through a ref: `load` is a new function every time a read starts or ends,
  // so an effect keyed on it read the whole history again after every read,
  // without end.
  const loadWalletActivityRef = useRef(walletActivity.load);
  loadWalletActivityRef.current = walletActivity.load;
  useEffect(() => {
    loadWalletActivityRef.current();
    // A payment's refresh always reads again, even during a read or inside the
    // freshness minute (#2192).
    return EventBus.on("transactions:refresh", () =>
      loadWalletActivityRef.current({ force: true }),
    );
  }, []);
  // A finished bank transfer leaves the in-flight list only after this history
  // read the bank again, so its bank row takes the pending row's place.
  useEffect(
    () => setHistoryBankReread(() => loadWalletActivityRef.current({ force: true, scope: "bank" })),
    [],
  );
  // Opening the history reads whatever is stale or was not read in full.
  useEffect(() => {
    if (activityOpen) loadWalletActivityRef.current();
  }, [activityOpen]);
  const walletHistory = useMemo(() => activityOrder(walletActivity.items), [walletActivity.items]);

  // "Add to address book" on an activity row: close the history and open the
  // book's add form on that recipient.
  const [addressBookSaveRequest, setAddressBookSaveRequest] = useState<SaveOffer | null>(null);
  useEffect(
    () =>
      EventBus.on<SaveOffer>("addressBook:saveDestination", (offer) => {
        if (!offer?.destination) return;
        setHistoryRail(null);
        setAddressBookSaveRequest(offer);
        setAddressBookOpen(true);
      }),
    [],
  );
  const clearAddressBookSaveRequest = useCallback(() => setAddressBookSaveRequest(null), []);

  // The amount typed on one side, expressed on the other: sats through the BTC
  // rate, euros and dollars through FX, straight between the two rails' own
  // currencies — the display currency is not a leg of it. Null when a rate is
  // missing, so the field stays blank rather than showing a made-up number.
  // A send's recipient is a rail of the Move card too, counted in what they get.
  const railIsBtc = useCallback(
    (key: string | null | undefined) =>
      key === SEND_RECIPIENT_RAIL ? sendSwap?.fiat === null : isBtcRail(key),
    [sendSwap],
  );
  const railFiatOf = useCallback(
    (key: string | null | undefined): FiatCode =>
      key === SEND_RECIPIENT_RAIL ? (sendSwap?.fiat ?? heldFiat) : railFiat(key, heldFiat),
    [sendSwap, heldFiat],
  );
  const swapCounterValue = useCallback(
    (typed: number, focus: "from" | "to"): number | null => {
      const source = focus === "from" ? swapFrom : swapTo;
      const target = focus === "from" ? swapTo : swapFrom;
      if (!source || !target || !Number.isFinite(typed)) return null;
      if (railIsBtc(source)) {
        return railIsBtc(target)
          ? typed
          : satsToFiatIn(typed, railFiatOf(target), btcQuote, fxRates);
      }
      if (railIsBtc(target)) return fiatToSats(typed, railFiatOf(source));
      return convertFiat(typed, railFiatOf(source), railFiatOf(target), fxRates);
    },
    [swapFrom, swapTo, btcQuote, fxRates, fiatToSats, railIsBtc, railFiatOf],
  );

  // The same number, formatted for the unfocused half.
  // The one way a figure is written on the Move card, whatever produced it: the
  // counter, the quote and the route rows are the same number at different
  // moments, so they cannot each bring their own grouping and rounding.
  const swapRailAmount = useCallback(
    (value: number, railKey: string): string => {
      if (railIsBtc(railKey)) return satsGlyph(value);
      return heldGlyph(value, railFiatOf(railKey));
    },
    [satsGlyph, heldGlyph, railIsBtc, railFiatOf],
  );

  const swapCounterAmount = useCallback(
    (typed: number, focus: "from" | "to"): string | null => {
      const value = swapCounterValue(typed, focus);
      if (value === null) return null;
      const target = focus === "from" ? swapTo : swapFrom;
      return target ? swapRailAmount(value, target) : null;
    },
    [swapCounterValue, swapFrom, swapTo, swapRailAmount],
  );

  // Read from the SNAPSHOT, not the singleton: the deposit address arrives with
  // Wirex's own load, and a Move opened before that answer would otherwise cache
  // "no card destination" and keep it after the address was there all along.
  const cardSwapTargetOf = useCallback(
    (toRailKey: string) => cardSwapTargetFor(swapFrom, toRailKey, wirex.depositAddress, heldFiat),
    [swapFrom, wirex.depositAddress, heldFiat],
  );

  // A chooser hands over to the Move card the way every other sheet hand-off
  // works: iOS cannot present a sheet in the same tick another is dismissed
  // (#522), and a Move card opened in the chooser's own tap is exactly that —
  // the presentation is swallowed and the tap does nothing.
  // Seeds both ends when the sheet OPENS: a source with fixed exits starts on
  // one of them. A user's pick of a source moves the destination the same way
  // (moveSourcePick); an unreachable destination is refused by the sheet (#1467).
  const setMovePair = useCallback(
    (from: RailKey | null, to: RailKey | null) => {
      // The IBAN is the same Wirex money as the card, and only the card is on
      // the Move sheet.
      const source = from === "iban" ? "visa" : from;
      const target = to === "iban" ? "visa" : to;
      setSwapFrom(source);
      const allowed = moveDestinationsForKey(source, heldFiat) as RailKey[] | null;
      setSwapTo(allowed && (!target || !allowed.includes(target)) ? allowed[0] : target);
    },
    [heldFiat],
  );

  useEffect(() => cancelMoveHandoff, [cancelMoveHandoff]);

  // The Move sheet opened from a card: Add money fixes the card as the
  // destination; Send only preselects the card as the source, and every
  // source stays pickable (null).
  const openLockedMove = useCallback(
    (
      from: RailKey,
      to: RailKey,
      lock: "to" | "exchange" | null,
      sources: RailKey[] | null = null,
      preset: {
        amount?: number;
        cashSwitch?: DisplayCurrency;
        exactReceive?: number;
        cardFirst?: { fiat: FiatCode; amount: number; wallet: number };
      } | null = null,
    ) => {
      cancelMoveHandoff();
      moveHandoffTimerRef.current = setTimeout(() => {
        moveHandoffTimerRef.current = null;
        setSendSwap(null);
        setMoveSources(sources);
        setMovePreset(preset?.amount);
        setMoveExactReceive(preset?.exactReceive);
        setCashSwitch(preset?.cashSwitch ?? null);
        setMoveCardFirst(preset?.cardFirst ?? null);
        setMoveLock(lock);
        setMovePair(from, to);
        setSwapVisible(true);
      }, MODAL_HANDOFF_DELAY_MS);
    },
    [cancelMoveHandoff, setMovePair],
  );

  // The moves with no exchange in them. The Move sheet prices and runs every
  // pair the swap contract names on both ends; what reaches here is the rest —
  // the wallet filling the card pocket that holds the SAME currency (and the
  // way back out), which is a plain transfer with nothing to quote, plus
  // Bitcoin → card, which settles to the Wirex smart account (a destination the
  // contract has no asset for, so that leg keeps the top-up sheet until it does).
  // Euro wallet → the card's euro pocket: one EURC transfer to the card's own
  // address. Both balances step the moment it is broadcast — they belong to the
  // same person, so nothing here waits for the chain. The service owns that
  // bookkeeping, because the moves have to be parked before it announces the
  // transaction. A failure is RAISED, not logged: the Move sheet is still up and
  // owns the wait, the failure and the retry.
  // Every decimal the token has, not cents: a full balance (the sheet sends the
  // exact figure when the user types the rounded one) goes out whole, and a
  // rounded-up "1.00" for 0.995018 would ask for money that is not there.
  const runEuroToCard = useCallback(async (amountEur: number) => {
    if (!(amountEur > 0)) return;
    await withCardTransferPill(
      () => sendEuroToCard(stableAmountText(amountEur)),
      (r) => r,
    );
  }, []);

  // The same transfer one currency over: USDC into the card's dollar pocket.
  const runDollarToCard = useCallback(async (amountUsd: number) => {
    if (!(amountUsd > 0)) return;
    await withCardTransferPill(
      () => sendDollarToCard(stableAmountText(amountUsd)),
      (r) => r,
    );
  }, []);

  // The same move backwards, in whichever currency the pocket holds.
  // `handleWithdraw` already owns the debit, the wallet's credit event and the
  // rollback, so this only hands it the amount and the asset — and passes its
  // outcome on. A withdrawal whose result is unknown AFTER the execution
  // approval is marked `unresolved`: the funds may have moved, so the sheet must
  // hold that state and refuse another attempt rather than inviting the user to
  // withdraw the same money twice.
  const runCardToWallet = useCallback(
    async (amount: number, asset: WirexWithdrawAsset, onSubmitted?: () => void) => {
      if (!(amount > 0)) return;
      // The second approval is asked for seconds after the first and signed by
      // this app: where the phone grants it, leaving the app in between still
      // finishes the withdrawal.
      const release = holdBackgroundTime("card-withdraw");
      try {
        await withCardTransferPill(
          () => wirexSend.handleWithdraw(stableAmountText(amount), asset, { onSubmitted }),
          null,
          // Completed on the pill and the rows leaving are one moment.
          { completesOnResolve: true, inFlightIdOf: (done) => done?.inFlightId },
        );
      } catch (error) {
        const unresolved = error instanceof WirexWithdrawUnconfirmedError;
        // A dismissed passkey prompt is a deliberate choice, not a failure to
        // report: nothing moved, so it goes back to the caller silently.
        if (!unresolved && isUserCancelledAuth(error)) throw error;
        // The user is being shown this, so support gets it with the chat open —
        // the same handling the card's own withdraw screen gives it. An
        // unresolved withdrawal is the one a person cannot settle alone.
        void reportErrorToSupport({
          error,
          userMessage: unresolved
            ? "I withdrew money from my card and the app could not confirm it yet."
            : "I tried to withdraw money from my card and it did not go through.",
        }).catch(() => {});
        if (unresolved) throw Object.assign(error, { unresolved: true });
        throw error;
      } finally {
        release();
      }
    },
    [wirexSend.handleWithdraw],
  );

  // The card's money in one currency, withdrawn to the wallet holding it. Taken
  // before it starts, so nothing starts a second one meanwhile; a definite
  // failure gives it back, an unconfirmed one may have moved it and keeps it.
  const claimCardMoney = useCallback(
    async (amount: number, fiat: FiatCode) => {
      setCardFoundClaimed(`${fiat}:${amount}`);
      setCardFoundRunning(true);
      try {
        await runCardToWallet(amount, fiat === "USD" ? "USDC" : "EURC");
      } catch (error) {
        if (!(error as { unresolved?: boolean } | null)?.unresolved) setCardFoundClaimed(null);
        throw error;
      } finally {
        setCardFoundRunning(false);
      }
    },
    [runCardToWallet],
  );
  const claimCardMoneyRef = useRef(claimCardMoney);
  claimCardMoneyRef.current = claimCardMoney;

  // What the card holds in a currency and may still be withdrawn (not claimed).
  const cardHeldIn = (fiat: FiatCode): number => {
    if (!cardActive || cardFoundRunning) return 0;
    const held = foundMoneyAmount(wirex.balancesByFiat?.[fiat]) ?? 0;
    return cardFoundClaimed === `${fiat}:${held}` ? 0 : held;
  };

  // ONE screen turns everything held in `fromFiat`, the wallet's and the
  // card's, into the other cash stable (#2194); with `switchTo` the cash
  // currency changes once its swap went out. False when nothing is held.
  const openCashConvert = (fromFiat: FiatCode, switchTo: DisplayCurrency | null): boolean => {
    const fromRail = fromFiat === "USD" ? "dollar" : "wallet";
    const wallet = (fromRail === "wallet" ? walletBalance : usdcBalance) ?? 0;
    const card = cardHeldIn(fromFiat);
    const amount = cashSwapAmount(wallet + card);
    if (amount === null) return false;
    openLockedMove(fromRail, fromRail === "wallet" ? "dollar" : "wallet", "to", [fromRail], {
      amount,
      ...(switchTo ? { cashSwitch: switchTo } : {}),
      ...(card > 0 ? { cardFirst: { fiat: fromFiat, amount: card, wallet } } : {}),
    });
    return true;
  };

  // The Move's card part: withdrawn with its own approvals, then waited for
  // until the real onchain balance holds it. Pending money is never priced.
  const moveCardFirstSteps = useMemo(() => {
    if (!moveCardFirst) return null;
    const { fiat, amount } = moveCardFirst;
    return cardFirstSteps({
      read: () => readCashOnchain(fiat),
      amount,
      withdraw: () => claimCardMoneyRef.current(amount, fiat),
    });
  }, [moveCardFirst]);
  // What the switch screen says it turns into what.
  const moveCardFirstNote = (() => {
    if (!moveCardFirst) return null;
    const { fiat, amount, wallet } = moveCardFirst;
    const toFiat: FiatCode = fiat === "USD" ? "EUR" : "USD";
    const target = convertFiat(amount + wallet, fiat, toFiat, fxRates);
    if (target === null) return null;
    const words = {
      wallet: heldGlyph(wallet, fiat),
      card: heldGlyph(amount, fiat),
      target: heldGlyph(target, toFiat),
    };
    return cashSwapAmount(wallet) === null
      ? t("screen.MoveSheet.switchCardOnly", words)
      : t("screen.MoveSheet.switchWithCard", words);
  })();

  // The amount travels with every hand-off that still needs a screen: a real
  // swap keeps its own, and opens on the figure the Move sheet already stated
  // instead of starting again at zero.
  // Lightning <-> Onchain, asked when the Move review opens: what arrives and
  // what it costs. Lightning to Onchain is the swap service's quote (held for
  // the send, so the review's order uses the same price); Onchain to Lightning
  // pays the miner fee on top of the amount.
  // The exit total the Move review showed, so the exit can refuse to take more.
  const reviewedExitRef = useRef<{ sats: number; debitSats: number } | null>(null);
  const prepareBitcoinMove = useCallback(
    async (sats: number): Promise<{ receiveSats: number; feeSats: number } | null> => {
      const amount = Math.max(0, Math.trunc(sats));
      if (!(amount > 0)) return null;
      if (swapFrom === "arkade" && swapTo === "onchain") {
        const toAddress = addressSnapshot.musig2Address.trim();
        // A collaborative exit: the amount arrives exactly and the operator's
        // exit fees come on top.
        reviewedExitRef.current = null;
        if (!toAddress) return null;
        const exitCost = await readArkadeExitCost();
        const debitSats = exitCost ? exitSpendSats(amount, toAddress, exitCost) : Number.NaN;
        if (!Number.isFinite(debitSats)) return null;
        reviewedExitRef.current = { sats: amount, debitSats };
        return { receiveSats: amount, feeSats: debitSats - amount };
      }
      if (swapFrom === "onchain" && swapTo === "arkade") {
        return { receiveSats: amount, feeSats: await estimateOnchainSendFeeSats() };
      }
      return null;
    },
    [swapFrom, swapTo, addressSnapshot.musig2Address],
  );

  const confirmSwap = useCallback(
    async (
      sourceAmount: number,
      onSafeToLeave?: () => void,
      consent?: ReviewConsent,
    ): Promise<MoveOutcome> => {
      if (!swapFrom || !swapTo) return "unhandled";

      // Euro wallet ↔ card is the SAME euro on both ends. There is no rate, no
      // route and nothing left to say, so Next performs the move: a second
      // screen asking for an amount that was already given, and a confirmation
      // of a decision already made, is the whole complaint.
      // Returned, not fired and forgotten: the sheet holds the screen until the
      // transfer resolves and shows its own failure state, and it closes itself
      // on success.
      const settleWallet = cardSettleWalletRail(heldFiat);
      if (swapFrom === settleWallet && isCardRail(swapTo)) {
        return (heldFiat === "USD" ? runDollarToCard : runEuroToCard)(sourceAmount).then(
          () => "transferred" as const,
        );
      }
      // Out of the card, into the wallet holding its currency: the card unwraps
      // its settlement synthetic (WEUR to EURC, WUSD to USDC).
      if (isCardRail(swapFrom) && swapTo === settleWallet) {
        return runCardToWallet(
          sourceAmount,
          heldFiat === "USD" ? "USDC" : "EURC",
          onSafeToLeave,
        ).then(() => "transferred" as const);
      }
      // Bitcoin ↔ Bitcoin is not a swap: the two rails share one asset. Moving
      // arkade → on-chain is the SAME operation as sending arkade to an external
      // Bitcoin address, only the destination is this wallet's own MuSig2
      // address: a collaborative exit (swapkit #467; the operator charges a fee
      // for fresh coins instead of refusing them). The reverse direction still
      // boards straight to the arkade boarding address.
      if (moveExits(swapFrom, swapTo)) {
        const sats = Math.max(0, Math.trunc(sourceAmount));
        const toAddress = addressSnapshot.musig2Address.trim();
        // No more than the review's total for exactly this amount, and never
        // an exit the review did not price.
        const reviewed = reviewedExitRef.current;
        if (sats > 0 && toAddress && reviewed?.sats === sats) {
          return withCardTransferPill(
            () =>
              offboardArkadeToOnchain({
                toAddress,
                amountSats: sats,
                maxDebitSats: reviewed.debitSats,
                // `given`, not `whenConfirmed`: it also marks the review ready.
                // An exit asks for no passkey before it is submitted, so
                // nothing else would ever let the button be tapped (#2122).
                ...(consent ? { onBeforeBroadcast: () => consent.given() } : {}),
              }),
            null,
            {
              preparing: true,
              inFlightIdOf: (sent) => sent.txid,
              // Prepared: its passkey waits for the review's tap, and the pill
              // shows only after it.
              ...(consent ? { liveAfter: consent.whenConfirmed() } : {}),
            },
          ).then(() => "transferred" as const);
        }
        return "unhandled";
      }
      if (swapFrom === "onchain" && swapTo === "arkade") {
        const sats = Math.max(0, Math.trunc(sourceAmount));
        let toAddress = addressSnapshot.currentAddress.trim();
        if (!toAddress) {
          // The arkade boarding address may not have hydrated yet while the
          // MuSig2 address did. Generate it now instead of silently doing
          // nothing on every Next press.
          const generated = await walletService.generateNewAddress();
          toAddress = (generated || addressSnapshot.currentAddress || "").trim();
        }
        if (!(sats > 0) || !toAddress) return "unhandled";
        return withCardTransferPill(
          () =>
            boardOnchainToArkade({
              toAddress,
              amountSats: sats,
              onchainSpendableSats,
              // `given`: a spend signed without a prompt still marks the review
              // ready and waits for its tap (#2122).
              ...(consent ? { beforeBroadcast: () => consent.given() } : {}),
            }),
          null,
          {
            preparing: true,
            inFlightIdOf: (sent) => sent.txid,
            // Prepared: built under the review, its passkey waits for the tap,
            // and the pill shows only after it.
            ...(consent ? { liveAfter: consent.whenConfirmed() } : {}),
          },
        ).then(() => "transferred" as const);
      }
      // Every other unpriceable pair — the card out to bitcoin, for one — has no
      // transfer here. Saying so leaves the user on the card they were filling
      // in, instead of closing as if the move had been made.
      return "unhandled";
    },
    [
      swapFrom,
      swapTo,
      runEuroToCard,
      runDollarToCard,
      runCardToWallet,
      addressSnapshot.musig2Address,
      addressSnapshot.currentAddress,
      onchainSpendableSats,
      heldFiat,
    ],
  );

  // What the Move sheet says, from the pair: Exchange bitcoin, Top up,
  // Withdraw from, Move to <balance>, or Send to <someone> (operation.html 11-16).
  const moveWords = (() => {
    const cardName = t("screen.MoveSheet.visaCard");
    const cardDigits = wirex.card?.last4 ? `\u00b7\u00b7\u00b7${wirex.card.last4}` : null;
    const toLabel = moveRails.find((rail) => rail.key === swapTo)?.label ?? "";
    if (cashSwitch) {
      const title = t("screen.MoveSheet.titleSwitch", { currency: toLabel });
      return {
        heading: { title },
        reviewTitle: title,
        verb: t("screen.MoveSheet.verbSwitch"),
        sendLabel: t("screen.MoveSheet.youSell"),
      };
    }
    if (sendSwap) {
      const who = sendHeader({
        person: sendSwap.recipient.person,
        identifier: sendSwap.address,
      });
      return {
        heading: { title: t("component.SendToTopbar.sendTo"), name: who.name, detail: who.detail },
        reviewTitle: t("component.SendReviewSheet.send"),
        verb: t("component.SendReviewSheet.send"),
        sendLabel: t("component.SendReviewSheet.youSend"),
        reviewTo: { name: who.name, detail: who.detail },
      };
    }
    if (isCardRail(swapTo)) {
      return {
        heading: { title: t("screen.MoveSheet.titleTopUp"), name: cardName, detail: cardDigits },
        reviewTitle: t("screen.MoveSheet.titleTopUp"),
        verb: t("screen.MoveSheet.titleTopUp"),
        sendLabel: t("component.SendReviewSheet.youSend"),
        sameOnArrival: !isBtcRail(swapFrom),
      };
    }
    if (isCardRail(swapFrom)) {
      return {
        heading: { title: t("screen.MoveSheet.titleWithdraw"), name: cardName, detail: cardDigits },
        reviewTitle: t("screen.MoveSheet.verbWithdraw"),
        verb: t("screen.MoveSheet.verbWithdraw"),
        sendLabel: t("component.SendReviewSheet.youSend"),
        sameOnArrival: true,
        fixedTo: { label: toLabel, image: mainCash === "wallet" ? EUR_FLAG : USD_FLAG },
      };
    }
    const fromBtc = isBtcRail(swapFrom);
    const toBtc = isBtcRail(swapTo);
    if (toBtc && !fromBtc) {
      return {
        heading: { title: t("screen.MoveSheet.titleExchange") },
        reviewTitle: t("screen.MoveSheet.titleExchange"),
        verb: t("screen.MoveSheet.verbBuy"),
        sendLabel: t("component.SendReviewSheet.youPay"),
        bareWhenOneSource: true,
      };
    }
    if (fromBtc && !toBtc) {
      return {
        heading: { title: t("screen.MoveSheet.titleExchange") },
        reviewTitle: t("screen.MoveSheet.titleExchange"),
        verb: t("screen.MoveSheet.verbSell"),
        sendLabel: t("screen.MoveSheet.youSell"),
        bareWhenOneSource: true,
      };
    }
    // Between two of the user's own balances of one kind.
    const title = t("screen.MoveSheet.titleMove", {
      balance: toBtc
        ? t(
            swapTo === "onchain"
              ? "screen.HomeScreen.railBitcoin"
              : "screen.HomeScreen.railBitcoinLightning",
          )
        : toLabel,
    });
    return {
      heading: { title },
      reviewTitle: title,
      verb: t("screen.MoveSheet.verbMove"),
      sendLabel: t("component.SendReviewSheet.youSend"),
    };
  })();
  // A bitcoin figure's value in the display currency, for the review's rows.
  const moveHomeValue = (value: number, railKey: string): string | null => {
    if (!isBtcRail(railKey) && !(railKey === SEND_RECIPIENT_RAIL && sendSwap?.fiat === null)) {
      return null;
    }
    const fiat = satsToHome(value);
    return fiat === null ? null : formatFiat(fiat, home, { style: "glyph" });
  };

  // A home rail as the Move card states it.
  const toMoveRail = (rail: Rail) => {
    const btc = isBtcRail(rail.key);
    const cardTarget = cardSwapTargetOf(rail.key);
    return {
      key: rail.key,
      // The two bitcoin wallets as every picker names them (#2094).
      label: btc
        ? t(
            rail.key === "onchain"
              ? "screen.HomeScreen.railBitcoin"
              : "screen.HomeScreen.railBitcoinLightning",
          )
        : rail.label,
      image: rail.image,
      accent: rail.accent,
      amount: rail.amount,
      held: btc
        ? satsWithHome(rail.available ?? 0)
        : heldGlyph(rail.available ?? null, railFiat(rail.key, heldFiat)),
      ...(rail.available != null ? { available: rail.available } : {}),
      unit: btc ? BTC_GLYPH : CURRENCIES[railFiat(rail.key, heldFiat)].fiatSymbol,
      whole: btc,
      ...(RAIL_SWAP_ASSET[rail.key] ? { asset: RAIL_SWAP_ASSET[rail.key] } : {}),
      ...(cardTarget ?? {}),
      // Both bitcoin rails are one asset to SwapKit, so the rail has to
      // say which wallet pays — and, as a destination, which one receives.
      // Without either, the swap silently uses the arkade wallet.
      ...(rail.key === "onchain" || rail.key === "arkade"
        ? { sendSource: rail.key === "onchain" ? ("onchain" as const) : ("arkade" as const) }
        : {}),
      // Every bitcoin rail states where a swap into it settles. Nothing
      // downstream may fall back to "the other one".
      ...(rail.key === "onchain" && addressSnapshot.musig2Address
        ? { settleAddress: addressSnapshot.musig2Address }
        : {}),
      // Into Lightning a swap settles onchain to the boarding address (no
      // provider swaps into the wallet's own Lightning address, swapkit #467).
      ...(rail.key === "arkade"
        ? addressSnapshot.currentAddress
          ? { settleAddress: addressSnapshot.currentAddress }
          : { loadBoardingAddress: () => walletService.generateNewAddress() }
        : {}),
    };
  };

  const [logoutConfirmVisible, setLogoutConfirmVisible] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const handleLogout = useCallback(async () => {
    setLogoutBusy(true);
    if ((await requestUserLogout()) === "failed") setLogoutBusy(false);
  }, []);

  // The home (home.html): the history icon spins while anything is in flight;
  // the profile carries the username's initial; the Bank & card card has three
  // states; the wallet block lists the cash balance, Bitcoin (Lightning), and
  // Bitcoin onchain only while it holds bitcoin.
  const paymentInProgress =
    moneyInFlight.length > 0 || pendingVtxoSats > 0 || onchainPendingSats > 0;
  const bankCard: "active" | "continue" | "activate" = !wirexRailsNeedActivation
    ? "active"
    : wirexPendingVerification
      ? "continue"
      : "activate";
  const cardBalanceText = carouselRails[0]?.amount ?? null;
  // The home row writes it like the wallet block's values (glyph, in the unit).
  const cardBalanceRow = carouselRails[0] ? unitGlyph(carouselRails[0].homeValue ?? null) : null;
  const cashRow = (key: "wallet" | "dollar"): WalletBlockRow & { homeValue: number | null } => {
    const held = key === "wallet" ? walletBalance : usdcBalance;
    const code = key === "wallet" ? "EUR" : "USD";
    return {
      homeValue: toHome(held, code),
      key,
      image: key === "wallet" ? EUR_FLAG : USD_FLAG,
      label: t(key === "wallet" ? "screen.HomeScreen.railEuro" : "screen.HomeScreen.railDollar"),
      // In the display unit like every other row: dollars read in euros when
      // the display currency is euro.
      value: held === null ? UNKNOWN_FIGURE : unitGlyph(toHome(held, code)),
    };
  };
  // Money in the other currency, in the wallet and on the card, offered by ONE
  // row that opens the one-screen switch into the cash currency (#2194). Never
  // opened by itself, and not while some of it is already leaving.
  const otherHeldTotal =
    heldChosen && inFlightRowsFor(moneyInFlight, [otherCash]).length === 0
      ? cashSwapAmount((otherCashReading ?? 0) + cardHeldIn(cardOtherFiat))
      : null;
  const cashConvertLabel =
    otherHeldTotal === null
      ? null
      : t("screen.HomeScreen.cashCanBecome", {
          amount: heldGlyph(otherHeldTotal, cardOtherFiat),
          currency: t(
            mainCash === "wallet" ? "screen.HomeScreen.railEuro" : "screen.HomeScreen.railDollar",
          ),
        });
  const cashConvertExtra = cashConvertLabel ? (
    <List>
      <ListAction
        accessibilityLabel={cashConvertLabel}
        onPress={() => openCashConvert(cardOtherFiat, null)}
      >
        <ListActionLeadingAvatar source={cardOtherFiat === "USD" ? USD_FLAG : EUR_FLAG} />
        <ListActionText>{cashConvertLabel}</ListActionText>
        <ListActionTrailIcon name="chevron-right" />
      </ListAction>
    </List>
  ) : null;

  // Money held in the other stable is never hidden: it keeps its own row until
  // the user swaps it (or, with no cash currency chosen, spends it).
  // Highest value on top, as on dev (each row compared in the home currency).
  // The Lightning balance is always "Bitcoin Lightning", also when it is the
  // only bitcoin balance (#2122): "Move to Bitcoin first" names the onchain one.
  const onchainRowShown = onchainActive && onchainSats > 0;
  const walletBlockRowsUnsorted: (WalletBlockRow & { homeValue: number | null })[] = [
    cashRow(mainCash),
    ...((otherCashReading ?? 0) > 0 ? [cashRow(otherCash)] : []),
    {
      key: "arkade",
      homeValue: arkadeSats === 0 ? 0 : satsToHome(arkadeSats),
      image: BTC_LOGO,
      label: t("screen.HomeScreen.railBitcoinLightning"),
      // One line per row (Lennard, 24 Nov 2026): the sats line under the
      // converted value made bitcoin rows taller than the cash row.
      value: inBitcoin ? satsGlyph(arkadeSats) : homeGlyph(satsToHome(arkadeSats)),
    },
    ...(onchainRowShown
      ? [
          {
            key: "onchain",
            homeValue: satsToHome(onchainSats),
            image: BTC_LOGO,
            label: t("screen.HomeScreen.railBitcoin"),
            value: inBitcoin ? satsGlyph(onchainSats) : homeGlyph(satsToHome(onchainSats)),
          },
        ]
      : []),
  ];
  const walletBlockRows: WalletBlockRow[] = sortByValueDescending(
    walletBlockRowsUnsorted,
    (row) => row.homeValue,
  ).map(({ homeValue: _value, ...row }) => row);

  return (
    <>
      <Screen>
        {/* grow-SHRINK, not grow: a flexShrink:0 box grows to its CONTENT in a
            browser instead of being capped by the screen, and the Scroll inside
            then never gets a bounded height — nothing scrolls anywhere on the
            PWA. Same defect DsSheetHost pins for full modals; this screen is not
            one, so it has to shrink on its own. */}
        <View chrome="canvas" direction="column" align="stretch" fill="grow-shrink">
          {/* The status bar's strip; the top bar is the scroll's first row and
              goes away with the content (home.html). */}
          <Header safeAreaTop chrome="canvas" />
          <Scroll safeAreaBottom>
            <View direction="column" align="stretch" fill="grow">
              <Topbar surface="transparent" layout="centered">
                <TopbarLeading>
                  <IconButton
                    icon="qr-scan"
                    variant="soft"
                    accessibilityLabel={t("screen.HomeScreen.scanA11yLabel")}
                    onPress={() => {
                      sendStartRef.current = [];
                      setScanFromSend(false);
                      setScanVisible(true);
                    }}
                  />
                </TopbarLeading>
                {/* The username between the buttons (Lennard, 23 Nov 2026; not on
                    home.html): who this is, and what others type to pay; shown
                    only once known. */}
                <TopbarCenter>
                  {username ? (
                    <Text size="lg" emphasis align="center" flow="truncate" lines={1}>
                      {`@${username}`}
                    </Text>
                  ) : null}
                </TopbarCenter>
                <TopbarTrailing>
                  {/* One button: settings, a spinner while a payment is in
                      progress; it opens Transaction history and Settings. */}
                  <HomeMenuButton
                    paymentInProgress={paymentInProgress}
                    onHistory={() => setActivityOpen(true)}
                    onSettings={openSettings}
                  />
                </TopbarTrailing>
              </Topbar>

              {/* Four equal spaces share the spare height: top bar to the total,
                  the total to the actions, the actions to the blocks, the card
                  to the bottom (home.html). */}
              <View fill="grow" />
              <View direction="column" align="center" paddingX="lg">
                {/* Eight taps here open the debug hub. */}
                <Pressable
                  onPress={handleGreetingPress}
                  accessibilityLabel={`${t("screen.HomeScreen.nuriBalance")}, ${total}`}
                >
                  <Text size="3xl" align="center">
                    {inBitcoin ? satsOrUnknown(totalSats, true) : total}
                  </Text>
                  {/* The other unit under the total: sats under a fiat total, and
                      the display-currency value under a bitcoin one (#2059);
                      left out while the price is unknown. The sats say they
                      are all balances together, not what Lightning can pay
                      (#1709). */}
                  {totalSats !== null ? (
                    <Text size="md" muted align="center">
                      {inBitcoin
                        ? total
                        : t("screen.HomeScreen.allBalances", { amount: satsGlyph(totalSats) })}
                    </Text>
                  ) : null}
                </Pressable>
              </View>
              <View fill="grow" paddingTop="sm" />
              <HomeActions
                actions={[
                  {
                    key: "send",
                    icon: "arrow-up",
                    label: t("actions.send"),
                    onPress: () => {
                      sendStartRef.current = [];
                      setRecipientSheetOpen(true);
                    },
                  },
                  {
                    key: "receive",
                    icon: "arrow-down",
                    label: t("actions.receive"),
                    onPress: () => setHomeMenu("receive"),
                  },
                  {
                    key: "exchange",
                    icon: "transfer-horizontal",
                    label: t("screen.HomeScreen.exchange"),
                    onPress: () => setHomeMenu("exchange"),
                  },
                ]}
              />
              <View fill="grow" paddingTop="sm" />
              <View direction="column" align="stretch" gap="sm">
                {/* Sats a dismissed sweep left waiting: its row reopens it. */}
                {pendingSweepExtra}
                {cashConvertExtra}
                <View paddingX="lg">
                  <WalletBlock
                    rows={walletBlockRows}
                    onRowPress={() => setActivityOpen(true)}
                    rowPressLabel={t("screen.AssetScreen.transactionHistory")}
                  />
                </View>
                <View paddingX="lg">
                  {bankCard === "active" ? (
                    <BankCardsCard
                      title={t("screen.HomeScreen.bankAndCard")}
                      balance={cardBalanceRow}
                      action={t("screen.HomeScreen.manage")}
                      onPress={() => setBankPageOpen(true)}
                    />
                  ) : bankCard === "continue" ? (
                    <BankCardsCard
                      title={t("screen.Settings.bankCards")}
                      body={t("screen.HomeScreen.bankCardsContinueBody")}
                      action={t("screen.HomeScreen.continue")}
                      onPress={() => void onboarding.continueVerification()}
                    />
                  ) : (
                    <BankCardsCard
                      title={t("screen.Settings.bankCards")}
                      body={t("screen.Settings.bankCardsBody")}
                      action={t("screen.Settings.activate")}
                      onPress={() => openRailRow("visa")}
                    />
                  )}
                </View>
              </View>
              <View fill="grow" paddingTop="sm" />
            </View>
          </Scroll>
        </View>
      </Screen>

      <BankCardPage
        visible={bankPageOpen}
        onClose={() => setBankPageOpen(false)}
        balance={cardBalanceText ?? UNKNOWN_FIGURE}
        // Every balance a payment can come from tops the card up (#2091): the
        // cash currency is a plain transfer, bitcoin and the other stable are
        // priced swaps into the card's settlement currency. Cash is the default.
        // Bitcoin Lightning has no route to the card's stable (swapkit #467), so
        // it is no top-up source (#2122).
        onTopUp={() =>
          openLockedMove(
            mainCash,
            "visa",
            "to",
            sendBalances.filter((balance) => balance !== "arkade"),
          )
        }
        onWithdraw={() => openLockedMove("visa", mainCash, "to", ["visa"])}
        onCardDetails={openCardDetails}
        onBankDetails={openBankDetails}
        // The details sheet shows the IBAN or the SWIFT account (#264).
        bankReady={wirexReceiveReady}
        frozen={lifecycle.activeCard?.isFrozen ?? wirex.isFrozen ?? null}
        onToggleFreeze={() => wirex.toggleFreeze(lifecycle.activeCard?.id)}
        extra={cardFoundExtra}
      />

      <SettingsScreen
        visible={settingsOpen}
        onClose={closeSettings}
        username={username}
        verification={verificationRow(wirexActivationInput)}
        onVerify={() => {
          const step = verificationRow(wirexActivationInput).action;
          if (!step) return;
          // The email step and the KYC browser hand-off present over the home;
          // Settings steps aside so they are not buried under it.
          closeSettings();
          setTimeout(() => {
            if (step === "resume") void onboarding.continueVerification();
            else onboarding.start();
          }, MODAL_HANDOFF_DELAY_MS);
        }}
        onOpenAddressBook={() => setAddressBookOpen(true)}
        onOpenEsim={() => setEsimOpen(true)}
        onOpenConnectedSites={() => setConnectedSitesOpen(true)}
        onLogout={() => setLogoutConfirmVisible(true)}
        onPickCashCurrency={(currency) => {
          closeSettings();
          // All of it, the card's part included, into the new currency on one
          // screen. Nothing held: nothing to swap, the switch is immediate.
          if (!openCashConvert(heldFiat, currency))
            void heldCurrencyService.setHeldCurrency(currency);
        }}
      />

      {/* An eSIM order's invoice opens the SAME Bitcoin send sheet a scanned
          Lightning invoice does, on top of the eSIM page. */}
      <WalletConnectSessionsSheet
        visible={connectedSitesOpen}
        onClose={() => setConnectedSitesOpen(false)}
      />

      <EsimScreen
        visible={esimOpen}
        onClose={() => setEsimOpen(false)}
        onPayInvoice={(invoice, amountSats) => {
          setSend(null);
          setBtcSendPrefill(invoice);
          setBtcSendAmountSats(amountSats > 0 ? String(Math.trunc(amountSats)) : undefined);
          setBtcSendSource("arkade");
        }}
      />

      {/* A saved destination opens the SAME send flow a scanned code does. */}
      <AddressBookScreen
        visible={addressBookOpen}
        onClose={() => {
          setAddressBookOpen(false);
          setAddressBookSaveRequest(null);
        }}
        loadBook={getAddressBook}
        onPay={payFromAddressBook}
        onPayCategory={payCategoryFromAddressBook}
        saveRequest={addressBookSaveRequest}
        onSaveRequestHandled={clearAddressBookSaveRequest}
        onSendAgainCash={sendAgainCashFromContact}
        onSendAgainBank={sendAgainBankFromContact}
      />

      <ReceiveBitcoinSheet
        visible={receiveScreen === "bitcoin"}
        onBack={backToReceiveMenu}
        onClose={() => setReceiveScreen(null)}
        lightningAddress={username ? nuriLightningAddress(username) : null}
        instantAddress={addressSnapshot.currentAddress || null}
        onchainAddress={onchainActive ? addressSnapshot.musig2Address : null}
        isGenerating={addressSnapshot.isGeneratingAddress}
        addressFailed={Boolean(addressSnapshot.addressError)}
        onRetry={retryArkadeAddress}
        createInvoice={async (amountSats) => {
          // The server receive API states an expiry only when it has one; the
          // screen counts down from a concrete deadline, so the corridor's own
          // 10-minute invoice life stands in rather than none.
          const created = await createArkadeLightningInvoice({ amountSats });
          return {
            invoice: created.invoice,
            expiresAtMs: created.expiresAtMs ?? Date.now() + (created.expirySeconds ?? 600) * 1000,
            swapId: created.id,
            paymentHash: created.paymentHash,
          };
        }}
        lightningProblem={(sats) => {
          // The corridor refuses amounts outside its range, and the payer's
          // wallet only sees an opaque error: said before the invoice is made.
          // Before the server's first answer nothing is known yet; the invoice
          // request reads the limits itself and refuses if there are none.
          if (!lightningLimits.loaded) return null;
          const problem = checkReceiveAmountSats(sats);
          const limits = lightningLimits.receive;
          return problem === "unavailable" || !limits
            ? t("screen.LightningInvoiceSheet.lightningUnavailable")
            : problem === "below_min"
              ? t("screen.LightningInvoiceSheet.amountBelowMin", {
                  sats: groupCount(limits.minSats),
                })
              : problem === "above_max"
                ? t("screen.LightningInvoiceSheet.amountAboveMax", {
                    sats: groupCount(limits.maxSats),
                  })
                : null;
        }}
      />
      {receivePayLink ? (
        <ReceivePayLinkSheet
          visible={receiveScreen === "link"}
          onBack={backToReceiveMenu}
          onClose={() => setReceiveScreen(null)}
          link={receivePayLink}
        />
      ) : null}

      <MoveSheet
        visible={swapVisible}
        onClose={() => setSwapVisible(false)}
        onReopenOnFailure={() => setSwapVisible(true)}
        rails={
          sendSwap
            ? [
                // The balances that can pay this recipient, and the recipient.
                ...sortByValueDescending(moveRails, (rail) => rail.homeValue)
                  .filter((rail) =>
                    sendBalanceOptions(sendSwap.recipient).some(
                      (option) => option.key === rail.key,
                    ),
                  )
                  .map(toMoveRail),
                {
                  key: SEND_RECIPIENT_RAIL,
                  label: sendSwap.recipient.person?.name ?? shortAddress(sendSwap.address),
                  image: sendSwap.recipient.person
                    ? contactAvatar({
                        label: sendSwap.recipient.person.name,
                        nuriUsername: sendSwap.recipient.person.nuriUsername,
                      })
                    : sendSwap.fiat === null
                      ? BTC_LOGO
                      : sendSwap.fiat === "USD"
                        ? USD_FLAG
                        : EUR_FLAG,
                  amount: "",
                  unit: sendSwap.fiat === null ? BTC_GLYPH : CURRENCIES[sendSwap.fiat].fiatSymbol,
                  whole: sendSwap.fiat === null,
                  asset: sendSwap.asset,
                  settleAddress: sendSwap.address,
                  settleKind: "external" as const,
                },
              ]
            : // The pickers list balances largest first (#1728); order only, the
              // pair the sheet opens on is still set by whoever opened it.
              sortByValueDescending(moveRails, (rail) => rail.homeValue).map(toMoveRail)
        }
        destinationsFor={(key: string) =>
          sendSwap ? [SEND_RECIPIENT_RAIL] : moveDestinationsForKey(key, heldFiat)
        }
        {...moveWords}
        {...(moveSources ? { sources: moveSources } : {})}
        {...(movePreset !== undefined ? { presetAmount: movePreset } : {})}
        homeValue={moveHomeValue}
        {...(sendSwap?.exactReceive !== undefined
          ? { exactReceive: sendSwap.exactReceive }
          : moveExactReceive !== undefined
            ? { exactReceive: moveExactReceive }
            : {})}
        saveContact={sendSwap ? saveContactOffer : null}
        // A plain 0x... taken to be on Base (#2173): warned before the review.
        note={
          sendSwap && paysAssumedBase(sendSwap.recipient.assumedBase, sendSwap.address)
            ? t("screen.WalletSendStablecoinModal.assumedBase")
            : moveCardFirstNote
        }
        cardFirst={moveCardFirstSteps}
        fromKey={swapFrom}
        toKey={swapTo}
        // Any source may be picked: the destination stays when the new pair is
        // open, else moves to the source's own default — never an impossible
        // pair. A destination pick is only handed over when it is reachable.
        onPickFrom={(key: string) => {
          // A send: another balance that swaps stays on this card; one that
          // pays the recipient directly opens its own amount screen.
          if (sendSwap) {
            const balance = key as SendBalance;
            if (isSwapRoute(routeFor(balance, sendSwap.recipient.destinations))) {
              setSwapFrom(balance);
              setSend({ recipient: sendSwap.recipient, balance });
            } else {
              switchSendBalance(balance);
            }
            return;
          }
          // Exchange: cash buys bitcoin and bitcoin sells into the cash balance.
          if (moveLock === "exchange") {
            setSwapFrom(key as RailKey);
            setSwapTo(isBtcRail(key) ? mainCash : "arkade");
            return;
          }
          // A fixed destination: only the source changes. Between the two
          // bitcoin wallets, picking the receiving one turns the move around.
          if (moveLock === "to") {
            if (key !== swapTo) setSwapFrom(key as RailKey);
            else if (isBtcRail(key) && isBtcRail(swapFrom)) {
              setSwapTo(swapFrom);
              setSwapFrom(key as RailKey);
            }
            return;
          }
          const pair = moveSourcePick(
            (from) => moveDestinationsForKey(from, heldFiat),
            { fromKey: swapFrom, toKey: swapTo },
            key,
          );
          setSwapFrom(pair.fromKey as RailKey);
          setSwapTo(pair.toKey as RailKey | null);
        }}
        counterAmount={swapCounterAmount}
        railAmount={swapRailAmount}
        counterValue={swapCounterValue}
        onConfirm={confirmSwap}
        // Arkade to EURC or USDC has no route (swapkit #467): the plain Lightning to Onchain move.
        prepareBitcoinMove={prepareBitcoinMove}
        onExecuted={({ quote, execution, saveToken: executedToken }) => {
          // A swap on the way to someone the user named: they are saved now.
          saveSentContact(executedToken);
          // The swap into the new cash currency went out: the wallet holds it now.
          if (cashSwitch) {
            void heldCurrencyService.setHeldCurrency(cashSwitch);
            setCashSwitch(null);
          }
          // A move INTO the card has no other owner until Wirex settles it: the
          // order is with the durable tracker, so the card states what was
          // bought now and the order's own settlement confirms or takes it back
          // — this session or after a restart.
          const credit = cardCreditForMove(swapTo, quote, execution, heldFiat);
          if (!credit) return;
          // A direct swap runs to its end before it returns, so its outcome is often already
          // known here. Crediting then would stack the figure on a balance that may already hold
          // it; the card is read as it is instead.
          if (takeEarlySettlement("card", credit.orderId) != null) {
            void wirexAccountService.silentRefresh(true);
            return;
          }
          void wirexAccountService
            .applyOptimisticCreditIn(credit.amount, credit.currency)
            .then((handle) => {
              // The outcome may land while the credit is being applied. Then nothing is parked and
              // there is nothing left to anticipate: the credit goes and the card is read as it is.
              const settled = parkOptimisticMove("card", credit.orderId, handle);
              if (settled == null) return;
              wirexAccountService.revertOptimisticBalance(handle);
              void wirexAccountService.silentRefresh(true);
            });
          void wirex.silentRefetch();
        }}
      />

      <BankRecipientSheet
        visible={wirexSend.pickVisible}
        onClose={wirexSend.closePick}
        onPick={(suggestion) => void wirexSend.pickSaved(suggestion)}
        onNew={wirexSend.pickNew}
      />

      <SepaRecipientModal
        visible={wirexSend.recipientVisible}
        onClose={wirexSend.closeRecipient}
        onContinue={wirexSend.handleRecipientContinue}
        prefilledIban={wirexSend.prefill?.iban}
        prefilledBic={wirexSend.prefill?.bic}
        prefilledFirstName={wirexSend.prefill?.firstName}
        prefilledLastName={wirexSend.prefill?.lastName}
      />

      <SepaAmountConfirmationModal
        visible={wirexSend.amountVisible}
        onClose={() => wirexSend.setAmountVisible(false)}
        wallet={wirex.wallet ?? ""}
        accountId={wirex.iban?.bankAccountId ?? ""}
        iban={wirexSend.recipient?.iban ?? ""}
        bic={wirexSend.recipient?.bic ?? ""}
        firstName={wirexSend.recipient?.firstName ?? ""}
        lastName={wirexSend.recipient?.lastName ?? ""}
        reference={wirexSend.recipient?.reference}
        onSuccess={() => {
          // The status pill reports the transfer (raised by the sheet).
          // Who it went to is saved once it went out (nothing when already saved).
          wirexSend.saveRecipientAfterSend();
          wirexSend.setAmountVisible(false);
          void wirex.silentRefetch();
        }}
      />

      {/* Send to a card: a saved payout card, or a new one, then the amount. */}
      <ChoiceSheet
        visible={cardPayout.cards !== null}
        onClose={cardPayout.closePick}
        title={t("screen.CardPayout.pickTitle")}
        subtitle={cardPayout.loadFailed ? t("screen.CardPayout.loadFailed") : undefined}
        items={(cardPayout.cards ?? []).map((c) => ({
          key: c.recipientId,
          icon: "card" as const,
          accent: "neutral" as const,
          label: c.name || t("screen.CardPayout.cardRow", { last4: c.last4 }),
          sublabel: t("screen.CardPayout.cardRow", { last4: c.last4 }),
        }))}
        onSelect={cardPayout.pick}
        footerAction={{
          key: ADD_PAYOUT_CARD_KEY,
          label: t("screen.CardPayout.addCard"),
          icon: "plus",
        }}
      />
      <CardPayoutAddModal
        visible={cardPayout.addVisible}
        onClose={cardPayout.closeAdd}
        onAdded={cardPayout.added}
        prefill={cardPayout.prefill}
        savedCards={cardPayout.savedCards}
      />
      <CardPayoutAmountModal
        visible={cardPayout.card !== null}
        onClose={cardPayout.closeAmount}
        wallet={wirex.wallet ?? ""}
        card={cardPayout.card}
        currency={heldFiat === "USD" ? "USD" : "EUR"}
        onSuccess={() => {
          cardPayout.closeAmount();
          void wirex.silentRefetch();
        }}
      />

      {/* Send to a UK bank account: a saved payee, or a new one, then the amount. */}
      <ChoiceSheet
        visible={ukPayout.payees !== null}
        onClose={ukPayout.closePick}
        title={t("screen.UkPayment.pickTitle")}
        subtitle={ukPayout.loadFailed ? t("screen.UkPayment.loadFailed") : undefined}
        items={(ukPayout.payees ?? []).map((p) => ({
          key: p.payeeId,
          icon: "bank" as const,
          accent: "neutral" as const,
          label:
            p.name ||
            t("screen.UkPayment.payeeRow", {
              sortCode: formatSortCodeInput(p.sortCode),
              last4: p.accountNumber.slice(-4),
            }),
          sublabel: t("screen.UkPayment.payeeRow", {
            sortCode: formatSortCodeInput(p.sortCode),
            last4: p.accountNumber.slice(-4),
          }),
        }))}
        onSelect={ukPayout.pick}
        footerAction={{
          key: ADD_UK_PAYEE_KEY,
          label: t("screen.UkPayment.addPayee"),
          icon: "plus",
        }}
      />
      <UkPayeeAddModal
        visible={ukPayout.addVisible}
        onClose={ukPayout.closeAdd}
        onAdded={ukPayout.added}
      />
      <UkPayoutAmountModal
        visible={ukPayout.payee !== null}
        onClose={ukPayout.closeAmount}
        wallet={wirex.wallet ?? ""}
        payee={ukPayout.payee}
        currency={home === "USD" ? "USD" : "EUR"}
        onSuccess={() => {
          ukPayout.closeAmount();
          void wirex.silentRefetch();
        }}
      />

      {/* Transaction history: each rail opens the list that already owns its
          rows, rather than a second reader of the same data. */}
      {/* Scanning from the home says nothing about which bitcoin rail should
          pay, so it uses BitcoinSendScreen's own default (arkade). The same
          accept-list the Bitcoin tab uses: its confirm path takes an ark or a
          mainnet address, so an invoice would dead-end on "invalid address". */}
      {/* One scanner for the whole app: it reads what the code IS and takes the
          matching route, rather than assuming the user meant bitcoin. Types with
          no destination here are refused inline instead of walking the user into
          a screen that would reject them. */}
      <QrScannerModal
        visible={scanVisible}
        paused={btcOverScanner}
        onClose={closeScanner}
        onResult={() => {}}
        onUnknown={async (raw) => {
          // A WalletConnect code: a site wants to pay from this wallet.
          if (isWalletConnectUri(raw)) {
            return (await pairWalletConnect(raw)) ? null : "unrecognized";
          }
          // An address or ENS name with its network named, like base:0x...
          const prefix = raw.trim().match(/^([a-z][a-z0-9]{1,11}):/i)?.[1];
          const named = prefix && networkOfPrefix(prefix) ? parseRecipientInput(raw) : null;
          if (named?.kind === "destinations" && named.destinations.length > 0) {
            return sendScanned({ destinations: named.destinations, person: null });
          }
          if (named?.kind === "ens" && named.network) {
            const network = named.network;
            // Resolved inside the scan's session: closing the scanner meanwhile ends it.
            return sendScanned(async () => {
              const address = await resolveEnsName(named.name).catch((): null => null);
              if (!address || !isValidEvmAddress(address)) return "unrecognized";
              return { destinations: [namedEvmDestination(address, network)], person: null };
            });
          }
          return "unrecognized";
        }}
        onParsedResult={async (result) => {
          // What the code IS decides the recipient; which balance pays is the
          // send flow's, the same as for a typed or picked recipient.
          const amountSats =
            "amountSats" in result && result.amountSats && result.amountSats > 0
              ? String(Math.trunc(result.amountSats))
              : undefined;
          switch (result.type) {
            case "bitcoin": {
              // An ark= or lightning= alternative settles instantly; prefer it.
              const ark = result.ark?.trim();
              const lightning = result.lightning?.trim();
              const destinations = ark
                ? [arkDestination(ark)]
                : lightning
                  ? [lightningDestination(lightning)]
                  : result.address
                    ? [bitcoinDestination(result.address)]
                    : [];
              if (destinations.length === 0) return t("screen.HomeScreen.scanNothingToSend");
              return sendScanned({ destinations, person: null, amountSats });
            }
            case "ark":
              return sendScanned({
                destinations: [arkDestination(result.address)],
                person: null,
                amountSats,
              });
            case "lightning-invoice":
              return sendScanned({
                destinations: [lightningDestination(result.invoice)],
                person: null,
                amountSats,
              });
            case "lightning-address":
            case "lnurl":
              return sendScanned({
                destinations: [
                  lightningDestination(result.type === "lnurl" ? result.url : result.address),
                ],
                person: null,
              });
            // CAIP-10 names its chain, and a bitcoin one is a bitcoin payment.
            case "caip10": {
              if (!result.address) return t("screen.HomeScreen.scanNothingToSend");
              if (result.namespace === "bip122") {
                return sendScanned({
                  destinations: [bitcoinDestination(result.address)],
                  person: null,
                });
              }
              if (result.namespace !== "eip155") return t("screen.HomeScreen.scanUnsupported");
              if (!isValidEvmAddress(result.address)) {
                return t("screen.HomeScreen.scanNothingToSend");
              }
              // A network a send reaches (lib/send/evmNetworks), else refused.
              const network = networkOfChainId(Number(result.chainRef));
              if (!network) return t("screen.HomeScreen.scanUnsupported");
              return sendScanned({
                destinations: [namedEvmDestination(result.address, network)],
                person: null,
              });
            }
            case "evm": {
              // An EIP-681 URI can name a chain, a function and an amount. Only
              // a plain send or an ERC-20 transfer of a token this wallet holds,
              // on the chain it holds it on, is something this app can pay.
              // A plain address on another network a send reaches is paid in
              // that network's stable (#1783); a token or native-coin request
              // there is refused rather than paid in another asset.
              const network = result.chainId != null ? networkOfChainId(result.chainId) : null;
              if (network && network !== "base") {
                const plain =
                  !result.functionName &&
                  result.transferRecipient == null &&
                  !(result.value != null && result.value > 0n);
                if (!plain || !isValidEvmAddress(result.address)) {
                  return t("screen.HomeScreen.scanUnsupported");
                }
                return sendScanned({
                  destinations: [namedEvmDestination(result.address, network)],
                  person: null,
                });
              }
              const wrongChain = result.chainId != null && result.chainId !== BASE_CHAIN_ID;
              const isTransfer = result.functionName === "transfer";
              const knownToken =
                isTransfer &&
                [BASE_EURC.address, BASE_USDC.address].some(
                  (token) => token.toLowerCase() === result.address.toLowerCase(),
                );
              if (wrongChain || (isTransfer && !knownToken)) {
                return t("screen.HomeScreen.scanUnsupported");
              }
              const address = isTransfer ? result.transferRecipient : result.address;
              if (!address || !isValidEvmAddress(address)) {
                return t("screen.HomeScreen.scanNothingToSend");
              }
              const usdc =
                isTransfer && result.address.toLowerCase() === BASE_USDC.address.toLowerCase();
              // A transfer URI states the amount in the token's own units, and
              // names the balance that pays it first.
              const amountStable =
                isTransfer && result.tokenAmount != null
                  ? formatUnits(result.tokenAmount, usdc ? BASE_USDC.decimals : BASE_EURC.decimals)
                  : undefined;
              // A token transfer pays only in that token. A link naming Base
              // names the network; one naming none is a plain 0x... (#1783).
              return sendScanned(
                {
                  destinations: [
                    knownToken
                      ? tokenDestination(address, usdc ? "USDC" : "EURC")
                      : result.chainId === BASE_CHAIN_ID
                        ? baseDestination(address)
                        : evmDestination(address),
                  ],
                  person: null,
                  ...(amountStable ? { amountStable } : {}),
                },
                knownToken ? [usdc ? "dollar" : "wallet"] : undefined,
              );
            }
            // A bank code goes to the SEPA recipient step with what it carried.
            case "sepa":
            case "iban": {
              if (!wirexBankReady) return t("screen.HomeScreen.scanBankUnavailable");
              const name = result.type === "sepa" ? (result.name ?? "").trim() : "";
              const parts = name ? name.split(/\s+/) : [];
              closeScanner();
              wirexSend.startSepaTo({
                iban: result.iban,
                bic: result.type === "sepa" ? (result.bic ?? "") : "",
                firstName: parts[0] ?? "",
                lastName: parts.slice(1).join(" "),
              });
              return undefined;
            }
            default:
              // Lightning invoices, LNURL and other chains have no rail here —
              // say so on the scanner rather than failing a screen later.
              return t("screen.HomeScreen.scanUnsupported");
          }
        }}
        // Every type the parser can name: without this list the scanner never
        // calls onParsedResult at all — it hands the raw string to onResult and
        // closes, so a scan did nothing. The switch above decides what each one
        // means, including the ones this app has no rail for.
        acceptTypes={[
          "bitcoin",
          "ark",
          "evm",
          "caip10",
          "sepa",
          "iban",
          "lightning-invoice",
          "lightning-address",
          "lnurl",
          "bolt12-offer",
          "monero",
          "zcash",
        ]}
        title={t("screen.HomeScreen.scanTitle")}
        pasteLabel={t("screen.HomeScreen.scanPasteLabel")}
        // Opened from the recipient step: no code in hand goes back to it,
        // with whatever the Paste read that the scanner could not route.
        onManualEntry={
          scanFromSend
            ? (prefill) => {
                closeScanner();
                // Set with the open itself: a hand-off cancelled by a lock or
                // reset leaves no stale text for the next recipient step.
                handOff(() => {
                  setRecipientPrefill(null);
                  setRecipientEntryPrefill(prefill);
                  setRecipientSheetOpen(true);
                });
              }
            : undefined
        }
      />

      <SendRecipientSheet
        visible={recipientSheetOpen}
        onClose={() => {
          setRecipientSheetOpen(false);
          setRecipientPrefill(null);
        }}
        prefillAddress={recipientPrefill}
        initialEntry={recipientEntryPrefill}
        // The amount screen opens over the recipient step, which then closes
        // underneath it: the home never shows in between.
        onRecipient={(chosen) => {
          // A named recipient is saved into this account's book once their
          // send succeeds: the attempt's token travels with the recipient into
          // the amount screen and comes back with its success.
          const token = chosen.saveName
            ? saveSlotRef.current.arm(chosen, originBookForSave())
            : null;
          const recipient = token != null ? { ...chosen, saveToken: token } : chosen;
          if (!routeSend(recipient)) {
            if (token != null) saveSlotRef.current.cancel(token);
            return false;
          }
          setTimeout(() => {
            setRecipientSheetOpen(false);
            setRecipientPrefill(null);
          }, SEND_SCREEN_HANDOVER_MS);
          return true;
        }}
        bankReady={wirexBankReady}
        // A saved bank account or card is paid by Visa & Banking: its screen
        // opens over the step, which closes underneath once it is covered.
        onBankOrCard={(row) => {
          const closeStep = () =>
            setTimeout(
              () => setRecipientSheetOpen(false),
              SEND_SCREEN_HANDOVER_MS + MODAL_HANDOFF_DELAY_MS,
            );
          const route = routeDestination(row.destination, row.contact.label);
          if (route.kind === "card") {
            cardPayout.startWith({ name: route.holder, number: route.number });
            closeStep();
            return;
          }
          void wirexSend
            .pickSaved({
              contact: row.contact,
              destination: row.destination,
              index: row.contact.destinations.indexOf(row.destination),
            })
            .finally(closeStep);
        }}
        onNewBank={() => {
          wirexSend.pickNew();
          setTimeout(() => setRecipientSheetOpen(false), SEND_SCREEN_HANDOVER_MS);
        }}
        onNewCard={() => {
          cardPayout.startNew();
          setTimeout(
            () => setRecipientSheetOpen(false),
            SEND_SCREEN_HANDOVER_MS + MODAL_HANDOFF_DELAY_MS,
          );
        }}
        // A UK bank account only where Visa & Banking sends to one: the UK
        // flow picks or adds the payee, then the pounds.
        onNewUkBank={
          !wirexRailsNeedActivation && wirex.ukSend === true
            ? () => {
                setRecipientSheetOpen(false);
                sendStartRef.current = [];
                void ukPayout.start();
              }
            : undefined
        }
        onScan={() => {
          setRecipientSheetOpen(false);
          setScanFromSend(true);
          handOff(() => setScanVisible(true));
        }}
      />

      <LogoutConfirmSheet
        visible={logoutConfirmVisible}
        onClose={() => setLogoutConfirmVisible(false)}
        onConfirm={handleLogout}
        busy={logoutBusy}
      />

      {/* The whole combined history. */}
      <DsSheetHost visible={activityOpen} onClose={() => setActivityOpen(false)} mode="full">
        <Header safeAreaTop chrome="canvas">
          <Topbar surface="transparent" layout="fluid">
            <TopbarTitle>{t("screen.AssetScreen.transactionHistory")}</TopbarTitle>
            <TopbarTrailing>
              <IconButton
                icon="cross"
                variant="soft"
                accessibilityLabel={t("common.close")}
                onPress={() => setActivityOpen(false)}
              />
            </TopbarTrailing>
          </Topbar>
        </Header>
        <Scroll safeAreaBottom>
          <ActivityList
            active={activityOpen}
            items={walletHistory}
            loading={walletActivity.loading}
            hideEmpty={walletActivity.failed}
            error={walletActivity.bankError}
            emptyText={t("screen.HomeScreen.activityEmpty")}
          />
        </Scroll>
      </DsSheetHost>
      <SwapStatusDetailSheet
        visible={historyOrderId != null}
        orderId={historyOrderId ?? ""}
        onClose={() => setHistoryOrderId(null)}
      />

      {/* Receive (home-receive-add.html), with From your bank among its
          choices. Before Bank & card is active, that row opens its activation. */}
      <ReceiveMenuScreen
        visible={homeMenu === "receive"}
        onClose={() => setHomeMenu(null)}
        username={username}
        hasPayLink={Boolean(receivePayLink)}
        onSelect={(choice) => {
          if (choice === "bank" && (bankCard !== "active" || !wirexReceiveReady)) {
            setHomeMenu(null);
            return handOff(() => openRailRow("visa"));
          }
          openReceiveScreen(choice);
        }}
      />
      <ReceiveBankScreen
        visible={receiveScreen === "bank"}
        onBack={backToReceiveMenu}
        onClose={() => setReceiveScreen(null)}
        holderName={wirex.holderName ?? null}
        ownNameOnly={wirex.ownNameOnly}
        {...visibleBankDetails(wirex.isAccountBlocked, wirex.iban)}
        {...visibleUkBankDetails(wirex.isAccountBlocked, wirex.ukBank)}
        {...visibleSwiftBankDetails(wirex.isAccountBlocked, wirex.swiftBank)}
      />

      <MenuSheet<string>
        visible={homeMenu === "exchange"}
        onClose={() => setHomeMenu(null)}
        title={t("screen.HomeScreen.exchange")}
        items={[
          {
            key: "exchange",
            icon: "transfer-horizontal" as const,
            label: t("screen.MoveSheet.titleExchange"),
          },
          ...(onchainActive
            ? [
                {
                  key: "move",
                  icon: "transfer-vertical" as const,
                  label: t("screen.HomeScreen.moveBitcoin"),
                  sublabel: t("screen.HomeScreen.moveBitcoinHint"),
                },
              ]
            : []),
        ]}
        onSelect={(key) => {
          setHomeMenu(null);
          // Opens on a buy from the cash balance; picking a bitcoin balance
          // that holds sats as the source turns it into a sell.
          if (key === "exchange") {
            const onchainHolds = onchainActive && onchainSats > 0;
            return openLockedMove(mainCash, "arkade", "exchange", [
              mainCash,
              ...(arkadeSats > 0 || !onchainHolds ? (["arkade"] as const) : []),
              ...(onchainHolds ? (["onchain"] as const) : []),
            ]);
          }
          // Between the two bitcoin wallets: the chip picks which one pays, the
          // other receives.
          const from: RailKey = onchainSats > 0 ? "onchain" : "arkade";
          openLockedMove(from, from === "onchain" ? "arkade" : "onchain", "to", [
            "arkade",
            "onchain",
          ]);
        }}
      />

      <BitcoinSendScreen
        visible={btcSendSource !== null}
        sendSource={btcSendSource ?? undefined}
        presetAddress={btcSendPrefill}
        presetAmountSats={btcSendAmountSats}
        person={send?.recipient.person ?? null}
        balanceOptions={send ? sendBalanceOptions(send.recipient) : undefined}
        onPickBalance={switchSendBalance}
        onClose={() => closeBtcSend()}
        onBack={send ? () => backToRecipientStep(() => closeBtcSend()) : undefined}
        saveContact={saveContactOffer}
        reviewOverScanner={btcOverScanner}
        onReviewDismiss={() => closeBtcSend(true)}
        onLeaveScanner={() => {
          setBtcOverScanner(false);
          closeScanner();
        }}
        // An invoice larger than the Lightning balance: the Move to Bitcoin
        // Lightning opens over it, prefilled; the invoice stays open under it
        // and is not paid by itself afterwards (#1709).
        lightningTopUpSources={lightningTopUpSources}
        onMoveToLightning={(from, sats) =>
          from === "onchain"
            ? openLockedMove("onchain", "arkade", "to", ["onchain"], { amount: sats })
            : // Cash is quoted for exactly the sats the invoice needs to arrive,
              // not for a source amount converted at the display price.
              openLockedMove(from, "arkade", "to", [from], { exactReceive: sats })
        }
        onSendSuccess={(payload) => {
          // The send's own status pill reports it.
          saveSentContact(payload.saveToken);
          // Reported after the screen closed: whatever is open now is another send.
          if (payload.afterClose) return;
          closeBtcSend();
        }}
      />

      <BitcoinTransactionsModal
        visible={historyRail === "bitcoin"}
        onClose={() => setHistoryRail(null)}
        // One history for both bitcoin rails: the on-chain rows of the MuSig2
        // wallet and of the Arkade boarding address, plus the Arkade wallet's
        // own off-chain history, in one timeline.
        rail="bitcoin"
        address={addressSnapshot.currentAddress}
        historyAddresses={[addressSnapshot.currentAddress, addressSnapshot.musig2Address]}
      />

      <WalletTransactionsModal
        visible={historyRail === "wallet" || historyRail === "dollar"}
        onClose={() => setHistoryRail(null)}
        // Euro and dollar are one address holding two tokens, so the token is
        // what separates the two histories.
        token={historyRail === "dollar" ? USDC_SCAN_TOKEN : EURC_SCAN_TOKEN}
        // Same split as the rails: this list is one token's history, so it
        // carries only the pending rows of the token it lists.
        pendingTransfers={inFlightAsWalletTransfers(
          moneyInFlight,
          historyRail === "dollar" ? "dollar" : "wallet",
        )}
        address={evmAddress}
        primaryAddress={evmAddress}
        onSendAgain={sendAgainFromCash}
      />

      {/* The IBAN row is a bank statement: card payments and on-chain deposits
          are other rails' rows and must not appear in it. */}
      <WirexCardTransactionsModal
        visible={historyRail === "iban" || historyRail === "visa"}
        onClose={() => setHistoryRail(null)}
        wallet={wirex.wallet}
        rails={historyRail === "iban" ? IBAN_HISTORY_RAILS : undefined}
        onSendAgain={handleSendAgain}
      />

      <WalletSendStablecoinModal
        visible={walletSend.isSendToWalletVisible}
        onClose={closeWalletSend}
        onBack={send ? () => backToRecipientStep(closeWalletSend) : undefined}
        prefilledAddress={walletSend.sendToWalletAddress}
        prefilledAmount={walletSend.sendToWalletAmount}
        maxStablecoinAvailable={sendTokenRail === "dollar" ? (usdcBalance ?? 0) : walletEur}
        person={send?.recipient.person ?? null}
        replacedAddress={send?.recipient.replacedAddress ?? null}
        assumedBase={send?.recipient.assumedBase ?? null}
        balanceOptions={send ? sendBalanceOptions(send.recipient) : undefined}
        balance={sendTokenRail}
        onPickBalance={switchSendBalance}
        saveContact={saveContactOffer}
        token={
          sendTokenRail === "dollar"
            ? {
                address: BASE_USDC.address,
                decimals: BASE_USDC.decimals,
                symbol: "USD",
                code: "USD",
              }
            : undefined
        }
        onSuccess={(payload) => {
          saveSentContact(payload?.saveToken);
          const amount = payload?.amount ?? 0;
          walletSend.setIsSendToWalletVisible(false);
          walletSend.setSendToWalletAddress(null);
          walletSend.setSendToWalletAmount(null);
          walletSend.setSendToWalletRail(null);
          // The money has left the wallet as far as the user is concerned: the
          // transfer is broadcast and the sheet is closing, so the balance moves
          // now instead of at the next poll. Debited on the rail that paid, and
          // parked under its transaction so a reverted one takes it back.
          if (amount > 0 && sendTokenRail === "dollar") {
            rememberOptimisticMove(
              "dollar",
              payload?.txHash,
              usdcBalanceStore.applyOptimisticDebit(amount),
            );
          } else if (amount > 0) {
            rememberOptimisticMove(
              "wallet",
              payload?.txHash,
              walletBalanceStore.applyOptimisticDebit(amount),
            );
          }
          // The send is reported by its status pill (raised by the sheet).
        }}
      />

      <WirexCardDetailsModal
        visible={reveal.visible}
        onClose={reveal.close}
        initialTab={reveal.initialTab}
        lockTab
        revealCardId={reveal.revealCardId}
        onRevealFailed={reveal.failed}
        onRevealCancelled={reveal.cancelled}
        holderName={wirex.holderName}
        ownNameOnly={wirex.ownNameOnly}
        {...visibleBankDetails(wirex.isAccountBlocked, wirex.iban)}
        {...visibleUkBankDetails(wirex.isAccountBlocked, wirex.ukBank)}
        {...visibleSwiftBankDetails(wirex.isAccountBlocked, wirex.swiftBank)}
        wallet={wirex.wallet}
        cardId={detailsSheetCardId(wirex, lifecycle.activeCard?.id)}
        isFrozen={lifecycle.activeCard?.isFrozen ?? wirex.isFrozen}
        isAccountBlocked={wirex.isAccountBlocked}
        freezeBusy={wirex.actionBusy}
        freezeError={wirex.actionError}
        onToggleFreeze={() => wirex.toggleFreeze(lifecycle.activeCard?.id)}
        onAddToWallet={lifecycle.openAppleWallet}
        // Issue and close, each behind its own gate.
        {...lifecycle.detailsProps}
        onRequestReveal={() => {
          if (!reveal.revealCardId) void lifecycle.revealCard();
        }}
      />

      <WirexAppleWalletModal
        visible={lifecycle.appleWallet.visible}
        onClose={lifecycle.appleWallet.close}
        cardId={lifecycle.appleWallet.cardId}
        onOpenWallet={lifecycle.appleWallet.openWalletApp}
      />

      {/* The card's other-currency money: withdrawn to the wallet holding it. */}
      <SweepClaimSheet
        visible={cardFoundVisible && sweepResult == null}
        result={null}
        figure={{
          amount: heldGlyph(cardOtherHeld, cardOtherFiat),
          detail:
            cardOtherFiat === home || toHome(cardOtherHeld, cardOtherFiat) === null
              ? null
              : homeGlyph(toHome(cardOtherHeld, cardOtherFiat)),
          logo: cardOtherFiat === "EUR" ? EUR_FLAG : USD_FLAG,
        }}
        onClaim={() => claimCardMoney(cardOtherHeld, cardOtherFiat)}
        onClose={() => setCardFoundVisible(false)}
      />

      <SweepClaimSheet
        visible={sweepResult != null}
        result={sweepResult}
        onClose={() => setSweepResult(null)}
        // Closing is not a success signal: the claim only submits transfers, and
        // the sheet keeps itself open when this app refused every balance.
      />

      <WirexEmailEntryModal
        visible={onboarding.emailEntryVisible}
        onClose={onboarding.cancel}
        onSubmit={(email) => void onboarding.submitEmail(email)}
        busy={onboarding.busy}
        failed={onboarding.failed}
        emailInUse={onboarding.emailInUse}
        savedEmail={onboarding.savedEmail}
      />
    </>
  );
};

// Structural only: the floating settings button over the body.

export default UnifiedHomeScreen;
