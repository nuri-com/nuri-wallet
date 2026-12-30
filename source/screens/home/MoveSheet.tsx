// @screen app.move
// Moves between the user's own balances and swaps on the way to someone, as
// operation.html draws them (boards 11-16): Buy bitcoin, Sell bitcoin, Top up,
// Withdraw from, and "Send to" for a swap to a recipient. The title says what
// the move is and where it goes, so the destination is fixed; the screen holds
// the figure centred, the other unit under it as a small button with ⇅ (tap it
// to type in that unit), the "From" chip (or the fixed "To" line of a
// withdrawal), the keypad and Review.
//
// Review prices the move through the swap contract and opens the review sheet
// over the screen: what leaves, what arrives (≈ when it is a price), the other
// prices behind "Show more", "Save as contact" for a recipient, and the button
// that runs it. Accepting is the single action that may move money. A pair no
// swap engine names (the card from its wallet, the two bitcoin wallets) is a
// transfer: the same review, then the caller moves it.
//
// The pair is chosen in RAILS, not tokens: BTC is two balances here (arkade and
// the legacy on-chain wallet) and they settle through different services.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  type ImageSourcePropType,
  LayoutAnimation,
  Platform,
  UIManager,
  View as RNView,
} from "react-native";
import {
  Button,
  ButtonIcon,
  ButtonText,
  Header,
  IconButton,
  List,
  ListItem,
  ListItemText,
  ListItemTextMuted,
  ListItemTextSuffix,
  ListSeparator,
  Scroll,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  Text,
  View,
} from "@ds";
import AmountKeypad from "../../components/AmountKeypad";
import { paymentTimingStart } from "../../lib/paymentTiming";
import { carriedAmountText } from "../../lib/amounts";
import { t } from "../../lib/i18n";
import { reportErrorToSupport } from "../../lib/support/reportErrorToSupport";
import { markPreparationStep } from "../../lib/preparationSteps";
import {
  PREPARE_DEADLINE_MS,
  preparationTimeoutDetail,
  watchPreparationDeadline,
} from "./preparationDeadline";
import { isUserCancelledAuth } from "../../lib/support/isUserCancelledAuth";
import { isUnresolvedCommitOutcome } from "../../services/swapkit/SwapKitV2CommitFlow";
import DsSheetHost from "../../components/DsSheetHost";
import SendAmountHero from "../../components/send/SendAmountHero";
import SendFromRow, { SendFixedBalance } from "../../components/send/SendFromRow";
import SendToTopbar from "../../components/send/SendToTopbar";
import { useFiatAmountInput } from "../../lib/useFiatAmountInput";
import type { SwapAssetId } from "../../services/swapkit/SwapContract";
import {
  moveSourceAmount,
  moveExitOverBalance,
  moveExits,
  moveSourceCeiling,
  moveSpendAmount,
  moveTransferBounds,
} from "./moveSpend";
import { amountAfterSourcePick, moveRailPairOpen, moveRailPickOpen } from "./movePairs";
import { type MoveSwapExecuted, useMoveSwap } from "./hooks/useMoveSwap";
import { whenV2MovePaid } from "../../services/swapkit/SwapKitV2MoveStatus";
import {
  cancelSwapKitV2OrderByUser,
  getSwapKitV2LastView,
  whenV2TrackingStops,
} from "../../services/swapkit/SwapKitV2PendingTracker";
import { noBounceWhenFits } from "../../lib/noBounceWhenFits";
import { v2OrderFundingSats } from "../../services/swapkit/SwapKitV2FundingAmount";
import {
  type ReviewConsent,
  type ReviewConsentState,
  armReviewConsent,
  isReviewConsentExpired,
} from "../../services/auth/reviewConsent";
import { usePreparedReview } from "../../components/send/usePreparedReview";
import ReviewPasskeyOverlay from "../../components/send/ReviewPasskeyOverlay";
import SwapProviderNote from "../../components/send/SwapProviderNote";
import SwapRouteChoices, { SwapRouteToggle } from "../../components/SwapRouteChoices";
import { swapRouteCardDetail } from "../../lib/formatting";
import type { SwapQuote } from "../../services/swapkit/SwapContract";
import { useMoveSwapBounds } from "./hooks/useMoveSwapBounds";
import { useArkadeOffboardMinSats } from "./hooks/useArkadeOffboardMinSats";
import { swapBoundBlock } from "../../services/swapkit/SwapAmountBounds";
import { useArkadeExitCost } from "../../services/arkade/arkadeExitCost";
import { getArkadeBoardingAddress } from "../../services/arkade/ArkadeAddressService";
import { exitMaxSats, exitSpendSats } from "../../services/arkade/internal/exitCost";
import AppFooter from "../../components/AppFooter";
import { bringCardMoneyIn } from "../../lib/send/cashSwitch";
import type { SaveContactOffer } from "../../lib/send/sendSaveSlot";

/** The longest a review waits on the wallet's payment before it lets go. */
const PAID_WAIT_CAP_MS = 180_000;
// A closing sheet stays on screen this long (its slide-away).
const SHEET_EXIT_MS = 400;
/** A price with less validity than this is priced again before its order is
 * prepared: the commit must not race the quote's own expiry. */
export const QUOTE_MIN_VALIDITY_MS = 20_000;

/** One side of a move: a balance that can give or take. */
export type SwapRail = {
  key: string;
  label: string;
  /** The rail's own logo — every rail has one, so no rail draws an icon.
   * A send's recipient carries their avatar. */
  image: ImageSourcePropType;
  /** This rail's balance, formatted. */
  amount: string;
  /** What it holds as the "From" sheet states it ("€ 100.00", "₿ 318 000 · € 299.86"). */
  held?: string;
  /**
   * The same balance as a number, in this rail's own unit (sats for bitcoin,
   * whole currency for the rest). What the card can actually spend — a price
   * for money that is not there is a price nothing could ever execute, and the
   * user only found out after the route list came back.
   */
  available?: number;
  /**
   * Glyph shown before the card's figures — "₿", "€", "$". The card's two
   * amounts are the largest text on the sheet and sit next to a keypad; a
   * three-letter code there eats the room the number needs. The rail picker's
   * rows below still state `amount` with its ISO code.
   */
  unit: string;
  /** Sats have no sub-unit, so their placeholder is "0", not "0.00". */
  whole: boolean;
  /**
   * What this balance is called in the swap contract. Absent for a rail no swap
   * engine can name, which moves by plain transfer and never has a price.
   */
  asset?: SwapAssetId;
  /**
   * Which bitcoin wallet pays, for the two rails that share one asset id. The
   * contract cannot tell them apart from the asset alone.
   */
  sendSource?: "arkade" | "onchain";
  /**
   * Where a swap INTO this rail settles. Same reason: one asset id, two rails,
   * and without an address the swap settles to whichever the service defaults
   * to — the other one.
   */
  settleAddress?: string;
  /** Only the wallet's own Arkade rail may request a boarding address. */
  loadBoardingAddress?: () => Promise<string | null | undefined>;
  /**
   * Which of the app's own balances this rail IS, for a swap that settles on it.
   * The address alone tells the durable order nothing about whose figure needs
   * correcting when it finally settles.
   */
  settleKind?: "card" | "external";
};

type Side = "from" | "to";

/** What the caller did with a pair the swap contract cannot price. */
export type MoveOutcome =
  // The money moved (or is broadcast) — this sheet is done.
  | "transferred"
  // Another screen took over and owns the rest; this sheet is already closing.
  | "handed-off"
  // Nothing ran: the pair has no transfer here. The sheet stays as it was.
  | "unhandled";

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Re-open this sheet after the snappy close when the move has to be shown
   * again: a moved price to accept, or a pair with nothing to run. */
  onReopenOnFailure?: () => void;
  rails: SwapRail[];
  /**
   * The destination keys a source may reach. Null — the default — means every
   * rail: which pairs work is normally answered by pricing them. Only a source
   * whose exits are FIXED names them, and the caller is what knows that.
   */
  destinationsFor?: (fromKey: string) => string[] | null;
  fromKey: string | null;
  toKey: string | null;
  onPickFrom: (key: string) => void;
  /** The title and, under it, where the move goes ("Top up" over "Visa card ···4729"). */
  heading: { title: string; name?: string | null; detail?: string | null };
  /** The review sheet's title and its button ("Buy bitcoin" / "Buy"). */
  reviewTitle: string;
  verb: string;
  /** The first review row's label: "You pay", "You sell", "You send". */
  sendLabel: string;
  /** A transfer that arrives whole: the review says "No fee". */
  sameOnArrival?: boolean;
  /** The balances the "From" chip offers; one or none = it states the source. */
  sources?: string[];
  /** A move whose destination is the point (a withdrawal): "To Euro" where the chip sits. */
  fixedTo?: { label: string; image: ImageSourcePropType };
  /** Buy and Sell name both sides in their title: with one source there is no From line (boards 11, 13). */
  bareWhenOneSource?: boolean;
  /** A swap to someone: who, as the review's first row. */
  reviewTo?: { name: string | null; detail: string | null };
  /** A bitcoin figure's value in the display currency ("€ 49.75"); null for the rest. */
  homeValue: (value: number, railKey: string) => string | null;
  /**
   * The typed amount expressed on the OTHER side, formatted — what the
   * unfocused half shows. Null while the pair or the rate is unknown.
   */
  counterAmount: (typed: number, focus: Side) => string | null;
  /**
   * Any figure on this card, written the way its rail writes figures. The card
   * has ONE way to write an amount: the counter and the quote are the same
   * number seen from two moments, and a second local formatter had them
   * disagreeing about grouping and rounding inside one control.
   */
  railAmount: (value: number, railKey: string) => string;
  /**
   * The same conversion as a raw number, used when the focus moves: the typed
   * amount is re-expressed in the newly focused side's unit, so switching sides
   * never silently reinterprets "25 euro" as "25 sats".
   */
  counterValue: (typed: number, focus: Side) => number | null;
  /**
   * A move with no exchange in it — a pair where one end has no swap asset —
   * with the amount expressed on the SOURCE side. There is no price to fetch
   * or accept for those, so they are handed back to the caller that transfers
   * them.
   *
   * The answer says what actually happened, because "no exchange" is not the
   * same as "handled": the caller transfers some of these pairs, hands others
   * to a screen of their own, and has nothing at all for the rest. A sheet that
   * assumed success closed itself over a move that never ran.
   */
  onConfirm: (
    sourceAmount: number,
    /** Called once the user's part is done and only a server settles: the
     * review lets go here instead of holding until the final result. */
    onSafeToLeave?: () => void,
    /** Lightning <-> Onchain: prepared while the review is read; the review's
     * tap confirms it, and nothing shows or is held before that. */
    consent?: ReviewConsent,
  ) => MoveOutcome | Promise<MoveOutcome>;
  /** Lightning <-> Onchain: what arrives and what the move costs, asked when
   * the review opens; null = not known (no fee row then, never "No fee"). */
  prepareBitcoinMove?: (sats: number) => Promise<{ receiveSats: number; feeSats: number } | null>;
  /** A priced move that ran, with what it bought — for the destination's books. */
  onExecuted?: (result: MoveSwapExecuted) => void;
  /**
   * A payment request: the destination must receive exactly this, in its own
   * unit. The amount is fixed (no keypad), priced on the settle side, and the
   * prices state what the source pays for it.
   */
  exactReceive?: number;
  /** An amount to open with, on the source side (a switch of the cash currency: all of it). */
  presetAmount?: number;
  /** A send to someone the user named on the way in: saved as a contact once it went out. */
  saveContact?: SaveContactOffer | null;
  /** A line over the button, e.g. that a plain 0x... is paid on Base (#2173). */
  note?: string | null;
  /**
   * The source's money on the card comes in first (a cash switch, #2194): the
   * button withdraws it, waits until it is really onchain and prices that real
   * total once. The amount is the whole of it, so there is no keypad.
   */
  cardFirst?: {
    withdraw: () => Promise<void>;
    /** The source's real onchain balance once the card money is in; null when late. */
    arrived: () => Promise<number | null>;
  } | null;
};

const MoveSheet: React.FC<Props> = ({
  visible,
  onClose,
  onReopenOnFailure,
  rails,
  destinationsFor,
  fromKey,
  toKey,
  onPickFrom,
  heading,
  reviewTitle,
  verb,
  sendLabel,
  sameOnArrival = false,
  sources,
  fixedTo,
  bareWhenOneSource = false,
  reviewTo,
  homeValue,
  counterAmount,
  counterValue,
  railAmount,
  onConfirm,
  prepareBitcoinMove,
  onExecuted,
  exactReceive,
  presetAmount,
  saveContact,
  note,
  cardFirst = null,
}) => {
  // Which side the keypad is typing into. The other side shows its value small
  // in its own row.
  const [focus, setFocus] = useState<Side>("from");
  // A transfer's review is open (a priced move's review is its quote list).
  const [transferReview, setTransferReview] = useState(false);
  const { amount, setAmount, handleChangeText, parsedAmount } = useFiatAmountInput();
  // An exact source amount read onchain (what arrived, or what the source
  // really holds): priced as it is until the amount is edited.
  const [pinnedSource, setPinnedSource] = useState<number | null>(null);
  // The card part of a cash switch: "moving" while it is withdrawn and on its
  // way, "late" when it did not show up in time, "in" once it is onchain.
  const [cardStep, setCardStep] = useState<"idle" | "moving" | "late" | "unread" | "in">("idle");
  const cardWithdrawnRef = useRef(false);
  const openingRef = useRef(0);
  // The accepted price, kept on the review while the order is created and the
  // wallet pays (the swap's own quotes are gone once the order exists).
  const [acceptedQuote, setAcceptedQuote] = useState<SwapQuote | null>(null);
  // The order exists and the wallet is still paying its part (the passkey, the
  // EVM key signing): the review stays up with its pending button until then.
  const [awaitingPaid, setAwaitingPaid] = useState(false);
  // Close on the pending review backs out of the order while its payment has
  // not left: it is cancelled on the server and dropped here, so it does not
  // come back as a pending move. "asked" until the order exists (it cannot be
  // cancelled before), "late" once the payment is out and it runs on.
  const [backOut, setBackOut] = useState<"no" | "asked" | "late">("no");
  const clearShownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backOutRef = useRef(false);
  const pendingOrderRef = useRef<string | null>(null);
  // The quote the review is prepared for. Declared with the other refs because
  // the swap's handoff clears it (see onExecuted below).
  const preparedQuoteRef = useRef<string | null>(null);
  const cancelPendingOrder = (orderId: string) => {
    void cancelSwapKitV2OrderByUser(orderId).then((cancelled) => {
      if (pendingOrderRef.current !== orderId) return;
      if (!cancelled) {
        setBackOut("late");
        return;
      }
      // Gone: back on the amount screen, as Close on a review always lands.
      pendingOrderRef.current = null;
      backOutRef.current = false;
      setBackOut("no");
      setAwaitingPaid(false);
      setConfirming(false);
    });
  };
  // The review's preparation ended without an order to confirm, and the review
  // says so with a Try again in place of its button: the Bitcoin network did
  // not answer (#2156), the preparation ran out of time (#2028), or a funded
  // swap for this pair is still running (#2318).
  const [prepareFailed, setPrepareFailed] = useState<"network" | "timeout" | "in_flight" | null>(
    null,
  );
  const swap = useMoveSwap({
    onRetryable: (reason) => {
      abandonPrepared();
      setPrepareFailed(reason === "order_in_flight" ? "in_flight" : "network");
    },
    onExecuted: (result) => {
      // The caller books the destination side before this closes: it is the only
      // side that knows which rail was picked, and the arriving money has no
      // other owner until the tracker settles minutes later.
      onExecuted?.(result);
      const orderId = result.execution?.orderId;
      // Ran to its end already (or failed after paying): nothing left to wait for.
      if (!orderId) {
        onClose();
        return;
      }
      // Closes once the wallet's part is out and the server knows: from then
      // the app may be closed. A stalled order still lets go after a while; its
      // pill and rows carry it.
      signedRef.current = true;
      setConfirming(false);
      setAwaitingPaid(true);
      pendingOrderRef.current = orderId;
      // The prepared quote's id is ROUTE-scoped, not amount-scoped
      // (`stable-to-btc:<optionId>`, SwapContract.ts): the next quote of the
      // same route carries the same id. Leaving it set made that next quote
      // look already-prepared, so the review effect early-returned without
      // arming a consent, without preparing and without arming the 45 s
      // deadline — the sheet sat on "Preparing…" forever and only a reload
      // cleared it (#2210). The preparation for this id is spent now.
      preparedQuoteRef.current = null;
      // Close was tapped while the order was still being created.
      if (backOutRef.current) cancelPendingOrder(orderId);
      void Promise.race([
        whenV2MovePaid(orderId),
        new Promise<void>((resolve) => setTimeout(resolve, PAID_WAIT_CAP_MS)),
      ]).then(() => {
        // Backed out of meanwhile: the review already went back to the amount.
        if (pendingOrderRef.current !== orderId) return;
        pendingOrderRef.current = null;
        // Still awaiting on screen while it slides away; cleared once gone.
        onClose();
      });
    },
    // The price moved before the commit: closing cleared the amount, so put the
    // same move back and reopen on its fresh price for the user to accept.
    // A failure before the order reached this device (nothing moved): the
    // review is still up in this flow, so it closes for the support chat that
    // opens with the report (#2008).
    onFailure: () => {
      setConfirming(false);
      setAwaitingPaid(false);
      onClose();
    },
    onRequote: (request) => {
      // The amount put back here is the one to reopen on: the pending clear
      // of the closing sheet must not take it.
      if (clearShownRef.current) {
        clearTimeout(clearShownRef.current);
        clearShownRef.current = null;
        setTransferReview(false);
        setConfirming(false);
      }
      setFocus("from");
      setAmount(carriedAmountText(request.amount, from?.whole === true));
      setPinnedSource(request.amount);
      onReopenOnFailure?.();
    },
  });
  const { reset: resetSwap } = swap;

  const from = rails.find((r) => r.key === fromKey) ?? null;
  const to = rails.find((r) => r.key === toKey) ?? null;
  // A pair with no route or transfer is never held: any source may be picked
  // (the caller moves the destination onto one it reaches), and a destination
  // the source cannot reach is greyed out with the reason.
  const pairOpen = (fromRail: string, toRail: string) =>
    moveRailPairOpen(destinationsFor, fromRail, toRail);
  const pairOpenFor = (side: Side, key: string): boolean =>
    moveRailPickOpen(destinationsFor, { fromKey, toKey }, side, key);
  // The "From" chip: the balances the caller offers (it knows they reach the
  // destination; between the two bitcoin wallets it offers both and turns the
  // move around), else every one that reaches it.
  const sourceOptions = sources
    ? rails.filter((rail) => sources.includes(rail.key))
    : rails.filter((rail) => rail.key !== toKey && (!toKey || pairOpen(rail.key, toKey)));

  useEffect(() => {
    if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
      UIManager.setLayoutAnimationEnabledExperimental(true);
    }
  }, []);

  // The sheet stays mounted between opens; a stale amount would survive into
  // the next pair.
  useEffect(() => {
    openingRef.current += 1;
    const clearShown = () => {
      clearShownRef.current = null;
      setAmount("");
      setPinnedSource(null);
      setTransferReview(false);
      setConfirming(false);
      setAwaitingPaid(false);
    };
    if (visible) {
      // Reopened before the last closing ended: start clean at once.
      if (clearShownRef.current) {
        clearTimeout(clearShownRef.current);
        clearShown();
      }
      return;
    }
    setFocus("from");
    resetSwap();
    // Withdrawn already: reopened, it only waits for the money again.
    setCardStep(cardWithdrawnRef.current ? "late" : "idle");
    // The sheet is still on screen while it slides away: clearing what it
    // shows now flashed "0.00" and a live button on a finished move. Cleared
    // once it is gone.
    if (clearShownRef.current) clearTimeout(clearShownRef.current);
    clearShownRef.current = setTimeout(clearShown, SHEET_EXIT_MS);
  }, [visible, setAmount, resetSwap]);
  useEffect(
    () => () => {
      if (clearShownRef.current) clearTimeout(clearShownRef.current);
    },
    [],
  );

  // A new switch starts with nothing withdrawn.
  useEffect(() => {
    cardWithdrawnRef.current = false;
    setCardStep("idle");
  }, [cardFirst]);

  // A payment request opens on the destination's fixed amount, priced at once:
  // there is nothing for the user to type.
  const requestKey = `${fromKey}>${toKey}:${exactReceive}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: priced once per opening and pair
  useEffect(() => {
    if (!visible || exactReceive === undefined) return;
    setFocus("to");
    setAmount(carriedAmountText(exactReceive, to?.whole === true));
  }, [visible, requestKey]);

  // A preset amount fills the keypad once per opening.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opening and amount
  useEffect(() => {
    if (!visible || presetAmount === undefined) return;
    setFocus("from");
    setAmount(carriedAmountText(presetAmount, from?.whole === true));
  }, [visible, presetAmount]);

  // A price is a price for ONE move, so every edit to the move withdraws it.
  // These are the only ways the move can change, which is why they wrap the
  // change instead of an effect watching the result of one.
  const changeAmount = (text: string) => {
    // A payment request's amount is the request's, not the user's to change.
    if (exactReceive !== undefined) return;
    setTransferReview(false);
    resetSwap();
    setPinnedSource(null);
    handleChangeText(text);
  };
  // Keypad callbacks held stable: the memoised keypad then skips re-render on
  // every digit, and only the figure repaints (#2209). The ref carries the
  // latest amount and changeAmount to the stable closures.
  const keypadRef = useRef({ amount, changeAmount });
  keypadRef.current = { amount, changeAmount };
  const onKeypadDigit = useCallback((digit: string) => {
    const { amount: current, changeAmount: change } = keypadRef.current;
    change(`${current}${digit}`);
  }, []);
  const onKeypadDecimal = useCallback(() => {
    const { amount: current, changeAmount: change } = keypadRef.current;
    change(`${current}.`);
  }, []);
  const onKeypadDelete = useCallback(() => {
    const { amount: current, changeAmount: change } = keypadRef.current;
    change(current.slice(0, -1));
  }, []);
  // A "From" pick can reverse the pair (Exchange bitcoin: cash pays for a buy,
  // bitcoin for a sell), so it is a third path that changes which rail the
  // focused half points at. What the amount was worth is taken here; once the
  // new pair arrives, the effect below re-expresses it (see
  // `amountAfterSourcePick`) instead of letting the digits change unit.
  const sourcePickRef = useRef<{
    focusedUnit: string | undefined;
    otherUnit: string | undefined;
    carried: number | null;
  } | null>(null);
  const pickSource = (key: string) => {
    if (!sources?.includes(key) && !pairOpenFor("from", key)) return;
    setTransferReview(false);
    resetSwap();
    setPinnedSource(null);
    const focused = focus === "from" ? from : to;
    const other = focus === "from" ? to : from;
    // The same source again changes no pair, so there is nothing to carry.
    sourcePickRef.current =
      key === from?.key
        ? null
        : {
            focusedUnit: focused?.unit,
            otherUnit: other?.unit,
            carried: parsedAmount > 0 ? counterValue(parsedAmount, focus) : null,
          };
    onPickFrom(key);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per new pair after a "From" pick
  useEffect(() => {
    const pick = sourcePickRef.current;
    if (!pick) return;
    sourcePickRef.current = null;
    const focused = focus === "from" ? from : to;
    const next = amountAfterSourcePick({
      focusedUnitBefore: pick.focusedUnit,
      focusedUnitAfter: focused?.unit,
      otherUnitBefore: pick.otherUnit,
      carried: pick.carried,
    });
    if (next.kind === "carry") changeAmount(carriedAmountText(next.value, focused?.whole === true));
    else if (next.kind === "clear") changeAmount("");
  }, [from?.key, to?.key]);
  // A pick that hands off (a recipient swap whose new source pays directly
  // closes this sheet without a new pair) never reaches the effect above, so a
  // closed sheet drops the pending carry: a later opening must not apply it.
  useEffect(() => {
    if (!visible) sourcePickRef.current = null;
  }, [visible]);

  const focusedRail = focus === "from" ? from : to;
  // The figure carries the focused side's unit — which currency the user is
  // expressing the move in is the whole point of the control.
  const figure =
    `${focusedRail?.unit ?? ""} ${amount || (focusedRail?.whole ? "0" : "0.00")}`.trim();
  // The unfocused half shows the SAME amount expressed on its own side, not its
  // balance: that is what makes the two fields one control.
  const counter = counterAmount(parsedAmount, focus) ?? "";
  // A payment request prices what the source pays: that is the figure once known.
  const quotedFrom =
    exactReceive !== undefined && swap.selectedQuote && from
      ? railAmount(swap.selectedQuote.sendAmount, from.key)
      : null;

  // The typed amount is an amount of MONEY. Anything that changes which rail the
  // focused half points at — moving the focus, or flipping the pair — has to
  // re-express it, or the same digits silently become a different sum.
  // BOTH paths go through here; handling only one is what turned "50 euro" into
  // "50 sats" on a flip.
  const carryAmountThrough = (change: () => void) => {
    const carried = parsedAmount > 0 ? counterValue(parsedAmount, focus) : null;
    // The carried figure is the amount expressed on the OTHER side, so that
    // rail's precision is the one it has to keep — whole units for sats, cents
    // for every fiat rail, whatever the figure's magnitude.
    const carriedRail = focus === "from" ? to : from;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    resetSwap();
    change();
    if (carried !== null) {
      // changeAmount applies the same cap the keypad does.
      changeAmount(carriedAmountText(carried, carriedRail?.whole === true));
    }
  };

  const focusSide = (side: Side) => {
    if (side === focus || exactReceive !== undefined) return;
    carryAmountThrough(() => setFocus(side));
  };

  // What leaves the source, whichever side the user chose to express the move
  // in — a price is always asked for on the deposit side. Typing the source's
  // stated (rounded) balance means ALL of it, so the exact balance goes — no
  // dust, and no "1 > 0.995018" refusal of the figure the sheet itself showed.
  const typedSourceAmount =
    focus === "from" ? parsedAmount : (counterValue(parsedAmount, focus) ?? 0);
  // Arkade to a stable pays the swap's deposit through the same collaborative
  // exit an Arkade to Bitcoin send uses, so it is read, shown and waited for
  // exactly like that one. The provider names the deposit address only after
  // the order exists, so the fee is priced with the boarding address this quote
  // already binds as its refund address.
  const arkadeToStable =
    from?.key === "arkade" && !!to?.asset && !["BTC", "BTC_LN", "BTC_ARKADE"].includes(to.asset);
  const [arkadeBoardingAddress, setArkadeBoardingAddress] = useState<string | null>(null);
  useEffect(() => {
    if (!visible || !arkadeToStable) {
      setArkadeBoardingAddress(null);
      return;
    }
    let live = true;
    void getArkadeBoardingAddress()
      .then((address) => live && setArkadeBoardingAddress(address || null))
      .catch(() => live && setArkadeBoardingAddress(null));
    return () => {
      live = false;
    };
  }, [visible, arkadeToStable]);
  // arkade -> onchain is a collaborative exit at the operator's live exit fees.
  const exitCost = useArkadeExitCost(
    visible && from?.key === "arkade" && (to?.key === "onchain" || arkadeToStable),
  );
  const exitAddress =
    to?.key === "onchain" ? to.settleAddress : arkadeToStable ? arkadeBoardingAddress : undefined;
  const exitSpend =
    exitCost && exitAddress ? (sats: number) => exitSpendSats(sats, exitAddress, exitCost) : null;
  const exitMax = exitCost && exitAddress ? exitMaxSats(exitAddress, exitCost) : null;
  // The most the source can be typed for. arkade -> on-chain carries the
  // exit's fees on top, so it states the exit's maximum and not the balance it
  // spends from (#1709).
  const sourceCeiling = moveSourceCeiling({
    available: from?.available,
    fromKey: from?.key,
    toKey: to?.key,
    exitMaxSats: exitMax,
  });
  const sourceAmount =
    pinnedSource ??
    (focus === "from" && from
      ? moveSourceAmount({ typed: typedSourceAmount, available: sourceCeiling, whole: from.whole })
      : typedSourceAmount);
  const hasAmount = sourceAmount > 0;
  // The operator's offboard floor, re-read on each open.
  const offboardMinSats = useArkadeOffboardMinSats(visible && from?.key === "arkade");
  // Measured on the SOURCE side whichever side was typed in: the figure the
  // keypad holds may be the destination's, and it is the source balance that
  // has to cover the move. It reads the rail's spendable balance — settled,
  // too-fresh and preconfirmed alike — so a freshly settled wallet is no longer
  // reported as empty here, which is why this gate is safe to state again.
  // What the move actually SPENDS, which is not always what was typed: a
  // quote states its own figure, and arkade -> on-chain (no quote) carries the
  // exit's fees, worked out in `moveSpend`, as the send screen does.
  const spendAmount = moveSpendAmount({
    sourceAmount,
    quotedSendAmount: swap.selectedQuote?.sendAmount,
    fromKey: from?.key,
    toKey: to?.key,
    exitSpend,
  });
  // Only the on-chain BTC route pays its deposit through the exit; the native
  // Arkade route settles off-chain and carries no exit fee.
  const arkadeSwapExit =
    arkadeToStable &&
    (swap.selectedQuote?.detail as { rail?: string } | null | undefined)?.rail === "BTC";
  // What leaves the Arkade balance for a priced Arkade-funded deposit: the
  // quote's sats plus the exit's fees, the figure the review states.
  const arkadeSwapDebit =
    arkadeSwapExit && exitSpend && swap.selectedQuote
      ? exitSpend(swap.selectedQuote.sendAmount)
      : null;
  // An exit is bounded by what it can deliver (the whole balance net of its
  // fees, spending everything so no change floor applies), not by the source
  // figure, which holds that floor back.
  const exitsNow = moveExits(from?.key, to?.key);
  // A pinned amount was read onchain, and the quote reads it again.
  const overBalance =
    exitsNow && exitSpend
      ? moveExitOverBalance({ sourceAmount, spendSats: spendAmount, exitMaxSats: exitMax })
      : pinnedSource === null &&
        from?.available != null &&
        (arkadeSwapDebit ?? spendAmount) > from.available;
  // An exit's fee is unknown until the operator's fees and the coins are read:
  // the CTA waits for it rather than let the balance itself be typed and sent.
  const exitCostUnknown = (exitsNow || arkadeSwapExit) && !exitSpend;
  // A source whose balance has not been read yet states no ceiling. That is not
  // "no limit": running a move against a figure nobody knows spends money the
  // rail may not hold, so the CTA waits for the read instead of guessing.
  const unknownBalance = from != null && from.available == null && pinnedSource === null;
  const pairChosen = !!from && !!to && from.key !== to.key && pairOpen(from.key, to.key);
  // The pair's route bounds, known BEFORE any price: an amount below every
  // route's minimum (or above every maximum) says so on the button instead of
  // pricing a move nothing will take. Transfers and unknown bounds: no block.
  const priced =
    pairChosen && !!from?.asset && !!to?.asset && !(from?.sendSource && to?.sendSource);
  const bounds = useMoveSwapBounds({
    from: priced ? from?.asset : undefined,
    to: priced ? to?.asset : undefined,
    sendSource: from?.sendSource,
  });
  // A transfer has no quote, but arkade -> onchain carries the offboard floor.
  const boundBlock = swapBoundBlock(
    sourceAmount,
    priced ? bounds : moveTransferBounds(from?.key, to?.key, offboardMinSats),
  );
  // Prices are on the table: the keypad steps aside for them, and the button
  // means "run this one" instead of "price it".
  const quoting = swap.quotes !== null;

  // The best runnable price is preselected; with more than one runnable route
  // the review offers the rest behind "Show more", and the pick is what is
  // prepared and committed (#2115).
  const selectedQuote = swap.selectedQuote;
  // Confirmed and running: the review's button is its pending circle until the
  // passkey and the order (or the transfer) are done; then the screen closes.
  const [confirming, setConfirming] = useState(false);

  // The swap is prepared while the review is read (its order, its transaction,
  // its passkey challenge), so the button is the signature: no second screen
  // and no wait after the tap. Nothing of it shows or is held before that tap,
  // and leaving the review cancels the order.
  const consentRef = useRef<ReviewConsent | null>(null);
  const [consent, setConsent] = useState<ReviewConsentState | null>(null);
  const preparedOrderRef = useRef<string | null>(null);
  const signedRef = useRef(false);
  // A prepared order that went stale under an open review is redone a couple
  // of times, then the review steps back to the amount.
  const redoneRef = useRef(0);
  const stopListeningRef = useRef<(() => void) | null>(null);
  // What the prepared order really asks the wallet to pay. A quote states a
  // ceiling on some routes; once the order exists its own figure is known, and
  // the review shows that: what is shown is what leaves.
  const [preparedSats, setPreparedSats] = useState<number | null>(null);
  const stopDeadlineRef = useRef<(() => void) | null>(null);
  const stopPrepareDeadline = () => {
    stopDeadlineRef.current?.();
    stopDeadlineRef.current = null;
  };
  useEffect(() => () => stopDeadlineRef.current?.(), []);
  // A price about to lapse was already priced again once for this review.
  const requotedForExpiryRef = useRef(false);
  const abandonPrepared = () => {
    stopPrepareDeadline();
    setPreparedSats(null);
    const armed = consentRef.current;
    stopListeningRef.current?.();
    stopListeningRef.current = null;
    consentRef.current = null;
    preparedQuoteRef.current = null;
    setConsent(null);
    if (!armed || signedRef.current) return;
    const orderId = preparedOrderRef.current;
    preparedOrderRef.current = null;
    // The cancel first (it stops the order's loop), then the waiting step.
    if (orderId) void cancelSwapKitV2OrderByUser(orderId);
    armed.cancel();
  };
  useEffect(() => {
    // Closing clears it once the sheet is gone (see the clear above).
    if (!visible) {
      pendingOrderRef.current = null;
      backOutRef.current = false;
      setBackOut("no");
    }
  }, [visible]);
  const pending = confirming || awaitingPaid;
  const shownQuote = selectedQuote ?? (awaitingPaid ? acceptedQuote : null);
  const preparable = visible && quoting && !!selectedQuote?.executable && swap.busy === null;
  // An Arkade-funded deposit is only prepared once its exit debit is known:
  // the commit carries that figure, and without it the order has no funder.
  const preparableId =
    preparable && !(arkadeSwapExit && (arkadeSwapDebit === null || overBalance))
      ? (selectedQuote?.id ?? null)
      : null;
  // Keyed on the reviewed quote and on each fresh pricing of it (the same
  // route can come back under the same id).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (!preparableId) {
      // The review is gone (closed, another amount, the sheet itself).
      if (!signedRef.current) abandonPrepared();
      setPrepareFailed(null);
      return;
    }
    if (preparedQuoteRef.current === preparableId) return;
    abandonPrepared();
    // Too little of the price's validity left to prepare and commit it: price
    // it again first. Nothing was accepted yet, so this is no re-quote of an
    // accepted price; once per review, so a short-lived price still runs.
    const expiresAt = selectedQuote?.expiresAt ?? null;
    if (
      expiresAt !== null &&
      expiresAt - Date.now() < QUOTE_MIN_VALIDITY_MS &&
      !requotedForExpiryRef.current
    ) {
      requotedForExpiryRef.current = true;
      swap.requote();
      return;
    }
    requotedForExpiryRef.current = false;
    setPrepareFailed(null);
    signedRef.current = false;
    preparedQuoteRef.current = preparableId;
    const armed = armReviewConsent();
    consentRef.current = armed;
    setConsent(armed.state());
    markPreparationStep(`start_${selectedQuote?.engine ?? "unknown"}`);
    // Bounded: a preparation that never reaches its tap lets go, cancels what
    // it prepared and offers to try again. Never once the user confirmed.
    const reviewed = selectedQuote;
    stopDeadlineRef.current = watchPreparationDeadline({
      consent: armed,
      stillCurrent: () => consentRef.current === armed && !signedRef.current,
      onExpired: (last) => {
        // Cancels the prepared order (when one exists) and stops its tracker.
        abandonPrepared();
        setPrepareFailed("timeout");
        markPreparationStep("deadline");
        const detail = preparationTimeoutDetail(reviewed, last);
        console.warn(`[MoveSheet] preparation timed out ${detail}`);
        void reportErrorToSupport({
          error: new Error(`swap_prepare_timeout: not ready after ${PREPARE_DEADLINE_MS}ms`),
          userMessage: "I tried to exchange money and the app kept preparing it. Nothing was sent.",
          detail,
        }).catch(() => {});
      },
    });
    // Heard for as long as this review is the armed one: the passkey becomes
    // ready well after the order exists, and the button must learn of it.
    let readyMarked = false;
    stopListeningRef.current = armed.subscribe(() => {
      if (consentRef.current !== armed) return;
      const now = armed.state();
      if (now.ready && !readyMarked) {
        readyMarked = true;
        markPreparationStep("ready");
      }
      setConsent(now);
      const orderId = preparedOrderRef.current;
      const asked = orderId ? v2OrderFundingSats(getSwapKitV2LastView(orderId)) : null;
      if (asked !== null) setPreparedSats(asked);
    });
    setAcceptedQuote(selectedQuote);
    void swap
      .confirm(saveContact?.token, {
        given: armed.given,
        // The exit is locked to the total the review showed, exactly as a
        // Bitcoin send locks its own debit.
        ...(arkadeSwapDebit !== null ? { maxDebitSats: arkadeSwapDebit } : {}),
        abandoned: () => consentRef.current !== armed || armed.state().ended,
        onOrderId: (orderId) => {
          // The review was left while the order was still being created.
          if (consentRef.current !== armed) {
            void cancelSwapKitV2OrderByUser(orderId);
            return;
          }
          preparedOrderRef.current = orderId;
        },
      })
      .then(() => {
        // Watched only from here: the order id is known before its tracking
        // starts, and "nothing is driving it" read that early would call a
        // fresh order ended and prepare a second one beside it.
        const orderId = preparedOrderRef.current;
        if (!orderId || consentRef.current !== armed) return;
        void whenV2TrackingStops(orderId).then(() => {
          // Ended before it was signed and the review is still up: the
          // passkey was dismissed or the preparation went stale. The order
          // is already cancelled; price and prepare it again.
          if (consentRef.current !== armed || signedRef.current) return;
          armed.expire();
          consentRef.current = null;
          preparedOrderRef.current = null;
          setConsent(null);
          setConfirming(false);
          redoneRef.current += 1;
          preparedQuoteRef.current = null;
          if (redoneRef.current > 2) {
            resetSwap();
            return;
          }
          swap.requote();
        });
      });
  }, [preparableId, swap.quotes, arkadeSwapDebit]);
  useEffect(() => {
    if (!visible) redoneRef.current = 0;
  }, [visible]);
  // A swap's button waits for its preparation; a transfer has none.
  const preparing = quoting && !pending && prepareFailed === null && !(consent?.ready ?? false);
  // Gave up preparing: the review offers to price and prepare it again.
  const retryPrepare = quoting && !pending && prepareFailed !== null;
  const reviewPriced = quoting || awaitingPaid;

  // The transfer runs with the review up and its button pending; the screen
  // closes once it went out. A transfer is money leaving, so a failure is not
  // swallowed: the screen closes and the support chat opens with a plain
  // report of this attempt (#2008), the same as a failed swap. "unhandled"
  // (nothing ran) keeps the sheet.
  const runTransfer = (prepared?: ReviewConsent): Promise<void> => {
    const amountToSend = sourceAmount;
    if (!(amountToSend > 0)) return Promise.resolve();
    if (!prepared) paymentTimingStart("move", { amount: amountToSend });
    else
      void prepared.whenConfirmed().then(
        () => paymentTimingStart("move", { amount: amountToSend }),
        () => {},
      );
    // Let go of early (a card withdrawal after its last approval): the later
    // result must not close whatever the user opened meanwhile.
    let left = false;
    return Promise.resolve(
      onConfirm(
        amountToSend,
        () => {
          left = true;
          onClose();
        },
        prepared,
      ),
    )
      .then((outcome) => {
        if (outcome === "unhandled") {
          setConfirming(false);
          onReopenOnFailure?.();
          return;
        }
        if (!left) onClose();
      })
      .catch((error: unknown) => {
        // Cancelling the passkey prompt is a deliberate choice, not a failure:
        // nothing was sent and nothing is reported; the review stays, live.
        // A prepared move left or gone stale before the tap is no failure either.
        if (isUserCancelledAuth(error) || isReviewConsentExpired(error)) {
          setConfirming(false);
          return;
        }
        if (!left) onClose();
        // Never a raw error to the user: the chat gets a plain report, the
        // technical detail goes into its silent dump. A caller that already
        // reported this failure with its own, more specific line (a card
        // withdrawal, also when it is unconfirmed) is not reported twice. An
        // unconfirmed outcome is never called failed and never retried here.
        void reportErrorToSupport({
          error,
          userMessage: isUnresolvedCommitOutcome(error)
            ? "I moved money between my accounts and the app could not confirm it."
            : "I tried to move money between my accounts and it did not go through.",
        }).catch(() => {});
      });
  };

  const priceFor = (amountToPrice: number, receive?: number) => {
    if (!from?.asset || !to?.asset) return;
    void swap.requestQuotes({
      from: from.asset,
      to: to.asset,
      amount: amountToPrice,
      ...(receive !== undefined ? { exactReceive: receive } : {}),
      ...(from.sendSource ? { sendSource: from.sendSource } : {}),
      ...(to.settleAddress ? { settleTarget: to.settleAddress } : {}),
      ...(to.loadBoardingAddress ? { loadBoardingAddress: to.loadBoardingAddress } : {}),
      ...(to.settleKind ? { destination: to.settleKind } : {}),
    });
  };

  // The card's money first, then ONE price for what really arrived (#2194).
  // Withdrawn once per switch: a retry only waits for it.
  const bringCardIn = async () => {
    if (!cardFirst || !pairChosen) return;
    const opening = openingRef.current;
    const withdrawn = cardWithdrawnRef.current;
    cardWithdrawnRef.current = true;
    setCardStep("moving");
    const result = await bringCardMoneyIn({
      withdrawn,
      withdraw: cardFirst.withdraw,
      arrived: cardFirst.arrived,
    });
    if (result.kind === "cancelled" || result.kind === "failed" || result.kind === "unread") {
      cardWithdrawnRef.current = false;
    }
    // Closed meanwhile: nothing to show, nothing to price.
    if (openingRef.current !== opening) return;
    if (result.kind === "cancelled") return setCardStep("idle");
    // The balance before could not be read: nothing moved, the button tries again.
    if (result.kind === "unread") return setCardStep("unread");
    if (result.kind === "failed") {
      // Reported with the chat open by the withdrawal itself.
      setCardStep("idle");
      onClose();
      return;
    }
    if (result.kind === "late") return setCardStep("late");
    setCardStep("in");
    setFocus("from");
    setPinnedSource(result.amount);
    setAmount(carriedAmountText(result.amount, from?.whole === true));
    priceFor(result.amount);
  };

  // Less onchain than asked: the user takes what is there, deliberately.
  const shortOf = swap.shortOf;
  const shortText = shortOf !== null && from ? railAmount(shortOf, from.key) : null;
  const takeShortAmount = () => {
    if (shortOf === null || !(shortOf > 0)) return;
    setFocus("from");
    setPinnedSource(shortOf);
    setAmount(carriedAmountText(shortOf, from?.whole === true));
    priceFor(shortOf);
  };
  const cardPending = cardFirst !== null && cardStep !== "in";

  const next = () => {
    if (cardPending) {
      void bringCardIn();
      return;
    }
    if (shortOf !== null) {
      takeShortAmount();
      return;
    }
    if (
      !from ||
      !to ||
      !pairChosen ||
      !hasAmount ||
      overBalance ||
      unknownBalance ||
      exitCostUnknown ||
      boundBlock
    )
      return;
    // No exchange, no price: the ends that no swap engine names are transfers,
    // and the caller moves those. The two bitcoin wallets share ONE asset, so
    // they are a transfer too — the caller offboards/onboards, there is no
    // route to price.
    const btcToBtc = Boolean(from.sendSource && to.sendSource);
    if (!from.asset || !to.asset || btcToBtc) {
      // Reviewed first, like a priced move; the review's button runs it.
      setTransferReview(true);
      return;
    }
    // For a payment request the source amount is only an estimate.
    priceFor(sourceAmount > 0 ? sourceAmount : (exactReceive ?? 0), exactReceive);
  };

  // ...and priced once it is in, without a press: a request has no amount to type.
  const autoQuotedRef = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: next() reads the current move
  useEffect(() => {
    if (!visible) {
      autoQuotedRef.current = null;
      return;
    }
    if (exactReceive === undefined || !pairChosen || !(parsedAmount > 0)) return;
    if (autoQuotedRef.current === requestKey || swap.quotes || swap.busy) return;
    autoQuotedRef.current = requestKey;
    next();
  }, [visible, exactReceive, pairChosen, parsedAmount, requestKey, swap.quotes, swap.busy]);

  // A named bound replaces the generic line: "Minimum 10 000 sats" tells the
  // user what to change, "No route right now" does not.
  const ctaLabel = swap.quoteFailed
    ? t("common.tryAgain")
    : swap.noRoute
      ? swap.noRouteReason || t("screen.MoveSheet.noRoute")
      : from && to && !pairOpen(from.key, to.key)
        ? t("screen.MoveSheet.pairUnavailable", { from: from.label, to: to.label })
        : boundBlock && from
          ? t(boundBlock.kind === "min" ? "swap.cta.minimum" : "swap.cta.maximum", {
              value: railAmount(boundBlock.value, from.key),
            })
          : overBalance
            ? t("screen.SepaAmountConfirmationModal.insufficientHint")
            : exitCostUnknown
              ? t("component.SendReviewSheet.preparing")
              : t("component.SendReviewSheet.review");
  const ctaDisabled =
    !pairChosen ||
    !hasAmount ||
    unknownBalance ||
    exitCostUnknown ||
    // The message beside a live button is a button that does nothing: `next()`
    // returns immediately on an over-balance amount, so the CTA has to say so.
    overBalance ||
    boundBlock !== null ||
    swap.noRoute;

  // A switch bringing card money in, or a source short of the amount, owns
  // the button until that is settled.
  const flowLabel = cardPending
    ? t(
        cardStep === "moving"
          ? "screen.MoveSheet.movingFromCard"
          : cardStep === "late" || cardStep === "unread"
            ? "common.tryAgain"
            : "component.SendReviewSheet.review",
      )
    : shortText !== null
      ? t(
          shortOf !== null && shortOf > 0
            ? "screen.MoveSheet.useAmount"
            : "screen.MoveSheet.onlyAvailable",
          {
            value: shortText,
          },
        )
      : null;
  const flowDisabled = cardPending
    ? !pairChosen || cardStep === "moving"
    : shortOf !== null
      ? !(shortOf > 0)
      : null;

  // The review is open while prices are on the table or a transfer is held.
  const reviewOpen = quoting || transferReview || awaitingPaid;

  // Lightning <-> Onchain (his rule: the review's button is the signature).
  // While the review is read the move is prepared (the Lightning order, or the
  // onchain transaction up to its passkey), so the tap signs at once; and the
  // review states what arrives and what it costs.
  const btcTransfer = transferReview && Boolean(from?.sendSource && to?.sendSource);
  const [btcCost, setBtcCost] = useState<{ receiveSats: number; feeSats: number } | null>(null);
  const btcSubject = btcTransfer ? `${from?.key}>${to?.key}:${sourceAmount}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the subject names the move
  useEffect(() => {
    setBtcCost(null);
    if (!btcSubject || !prepareBitcoinMove) return;
    let live = true;
    void prepareBitcoinMove(sourceAmount)
      .then((cost) => {
        if (live) setBtcCost(cost);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [btcSubject]);
  // An exit is prepared only once the review states its cost: it is bound to
  // exactly that debit, never sent unpriced.
  const btcPriced = !moveExits(from?.key, to?.key) || btcCost !== null;
  const preparedBtc = usePreparedReview({
    active: visible && btcTransfer && btcPriced,
    shown: visible && btcTransfer,
    subject: btcSubject,
    start: (armed) => runTransfer(armed),
    onGiveUp: () => setTransferReview(false),
  });
  const closeReview = () => {
    setTransferReview(false);
    resetSwap();
  };
  // A swap's pending review can still be backed out of; a transfer (one
  // signature, no order) cannot, so its Close waits like the button does.
  const canBackOut = pending && reviewPriced && backOut === "no";
  // Confirmed with the tap but not signed yet (the passkey sheet is still up or
  // was just answered): the order is the prepared one.
  const orderToBackOut = () => pendingOrderRef.current ?? preparedOrderRef.current;
  const closePendingReview = () => {
    if (!canBackOut) return;
    backOutRef.current = true;
    setBackOut("asked");
    const orderId = orderToBackOut();
    if (orderId) {
      pendingOrderRef.current = orderId;
      cancelPendingOrder(orderId);
    }
  };

  // What leaves and what arrives, as the review states them: the bitcoin
  // figures carry their value in the display currency after them.
  // A Lightning <-> Onchain move delivers the amount and its fee comes on top,
  // so what leaves is the two together (#2122).
  const quotedSend = quotedFrom
    ? (shownQuote?.sendAmount ?? sourceAmount)
    : reviewPriced && shownQuote
      ? shownQuote.sendAmount
      : btcTransfer && btcCost
        ? btcCost.receiveSats + btcCost.feeSats
        : sourceAmount;
  // The order's own figure once it is prepared (never above what was quoted:
  // the wallet refuses that).
  const sentValue =
    preparedSats !== null &&
    reviewPriced &&
    shownQuote?.from.startsWith("BTC") &&
    preparedSats <= shownQuote.sendAmount
      ? preparedSats
      : quotedSend;
  const sentText = from ? railAmount(sentValue, from.key) : "";
  const sentTail = from ? homeValue(sentValue, from.key) : null;
  const gotValue = reviewPriced && shownQuote ? shownQuote.receiveAmount : null;
  const gotText =
    to && gotValue !== null
      ? `${exactReceive === undefined && to.whole ? "\u2248 " : ""}${railAmount(gotValue, to.key)}`
      : null;
  const gotTail = to && gotValue !== null ? homeValue(gotValue, to.key) : null;
  // Only runnable routes are offered: a route that cannot run is no choice.
  const routeChoices = (swap.quotes ?? [])
    .filter((quote) => quote.executable)
    .map((quote) => ({
      id: quote.id,
      // A payment request receives the same everywhere; what differs is the cost.
      label:
        exactReceive !== undefined && from
          ? railAmount(quote.sendAmount, from.key)
          : to
            ? railAmount(quote.receiveAmount, to.key)
            : "",
      sublabel: swapRouteCardDetail({
        path: quote.path,
        providers: quote.providers,
        etaSeconds: quote.etaSeconds,
      }),
    }));
  // The other routes, opened from the provider sentence and closed in place.
  // Only shown or hidden: the selection, the prices and the prepared order are
  // untouched. Held here so a fresh pricing under the open review keeps it.
  const [routesShown, setRoutesShown] = useState(false);
  useEffect(() => {
    if (!quoting) setRoutesShown(false);
  }, [quoting]);
  const canShowRoutes = quoting && routeChoices.length > 1;
  // Carried out by a third-party swap: every priced move, and Arkade to
  // Onchain below the exit ceiling (the Lightning corridor). The exit and
  // Onchain to Arkade are no swap.
  const viaSwap =
    reviewPriced || (btcTransfer && from?.key === "arkade" && to?.key === "onchain" && !exitsNow);
  const reviewRows: { key: string; label: string; text: string; suffix?: string | null }[] = [
    ...(reviewTo && (reviewTo.name || reviewTo.detail)
      ? [
          {
            key: "to",
            label: t("component.SendReviewSheet.to"),
            text: (reviewTo.name ?? reviewTo.detail) as string,
            suffix: reviewTo.name ? reviewTo.detail : null,
          },
        ]
      : []),
    { key: "send", label: sendLabel, text: sentText, suffix: sentTail },
    // An Arkade-funded deposit is that same exit: what leaves the balance on
    // top of the deposit is its fee, stated here as the exit review states it.
    ...(arkadeSwapDebit !== null && from
      ? [
          {
            key: "fee",
            label: t("component.SendReviewSheet.fee"),
            text: railAmount(
              Math.max(0, arkadeSwapDebit - (shownQuote?.sendAmount ?? 0)),
              from.key,
            ),
            suffix: homeValue(
              Math.max(0, arkadeSwapDebit - (shownQuote?.sendAmount ?? 0)),
              from.key,
            ),
          },
        ]
      : []),
    ...(btcTransfer && btcCost && to && from
      ? [
          {
            key: "get",
            label: t("screen.MoveSheet.youGet"),
            // The exit delivers the amount exactly.
            text: railAmount(btcCost.receiveSats, to.key),
            suffix: homeValue(btcCost.receiveSats, to.key),
          },
          {
            key: "fee",
            label: t("component.SendReviewSheet.fee"),
            text: railAmount(btcCost.feeSats, from.key),
            suffix: homeValue(btcCost.feeSats, from.key),
          },
        ]
      : gotText
        ? [{ key: "get", label: t("screen.MoveSheet.youGet"), text: gotText, suffix: gotTail }]
        : transferReview && sameOnArrival && !btcTransfer
          ? [
              {
                key: "fee",
                label: t("component.SendReviewSheet.fee"),
                text: t("component.SendReviewSheet.noFee"),
              },
            ]
          : []),
  ];

  // The other unit under the figure: what the typed amount is on the other
  // side, and the way to type in that unit. Same unit on both ends (the card
  // from its wallet) has nothing to switch to.
  const otherSide: Side = focus === "from" ? "to" : "from";
  const switchable =
    !!from && !!to && from.unit !== to.unit && exactReceive === undefined && !cardFirst;
  const fromSlot = fixedTo ? (
    // A withdrawal says where the money lands: nothing to pick.
    <SendFixedBalance
      label={t("screen.MoveSheet.to")}
      value={fixedTo.label}
      image={fixedTo.image}
    />
  ) : from && !(bareWhenOneSource && sourceOptions.length <= 1) ? (
    <SendFromRow<string>
      options={sourceOptions.map((rail) => ({
        key: rail.key,
        label: rail.label,
        sublabel: rail.held ?? rail.amount,
        image: rail.image,
      }))}
      current={from.key}
      fallback={{ label: from.label, image: from.image }}
      disabled={exactReceive !== undefined && sourceOptions.length <= 1}
      onPick={pickSource}
    />
  ) : null;

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <SendToTopbar
        header={{
          title: "send-to",
          name: heading.name ?? null,
          detail: heading.detail ?? null,
        }}
        titleText={heading.title}
        trailing={
          <IconButton
            icon="cross"
            variant="soft"
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          />
        }
      />
      <Scroll ref={noBounceWhenFits}>
        <View
          direction="column"
          align="stretch"
          justify="between"
          gap="lg"
          paddingX="lg"
          paddingBottom="lg"
          fill="grow"
        >
          <SendAmountHero
            figure={quotedFrom ?? figure}
            figureA11y={quotedFrom ?? figure}
            {...(switchable && counter
              ? {
                  toggle: {
                    label: counter,
                    a11y: `${counter}, ${t("common.swapCurrency")}`,
                    onPress: () => focusSide(otherSide),
                  },
                }
              : {})}
            from={fromSlot}
            // What the paying balance can move, under its From line, and
            // alone where Buy and Sell show no From line (asked for beyond
            // operation.html 11 and 13, which leave it "on hold"); Withdraw
            // states where it lands instead. The most that can be typed
            // (#1709), and the line keeps its room for a moment the figure is
            // unknown: switching Onchain and Lightning drew one frame without
            // it and the figure and chip jumped.
          />
          {exactReceive === undefined && !cardFirst ? (
            <AmountKeypad
              onDigit={onKeypadDigit}
              onDecimal={onKeypadDecimal}
              onDelete={onKeypadDelete}
            />
          ) : null}
        </View>
      </Scroll>
      <AppFooter>
        {note ? (
          <Text size="sm" muted align="center">
            {note}
          </Text>
        ) : null}
        {shortText !== null || (cardPending && (cardStep === "late" || cardStep === "unread")) ? (
          <Text size="sm" muted align="center">
            {shortText !== null
              ? t("screen.MoveSheet.onlyAvailable", { value: shortText })
              : cardStep === "unread"
                ? t("screen.MoveSheet.balanceUnread")
                : t("screen.MoveSheet.cardMoneyLate")}
          </Text>
        ) : null}
        {/* Pricing: the button waits with its pending circle; the review rises once the price is in. */}
        <Button
          size="lg"
          variant="solid"
          accent="lilac"
          disabled={(flowDisabled ?? ctaDisabled) || swap.busy !== null}
          onPress={next}
        >
          {swap.busy !== null || (cardPending && cardStep === "moving") ? (
            <ButtonIcon name="spinner" />
          ) : null}
          <ButtonText>
            {swap.busy !== null ? t("screen.MoveSheet.findingRoute") : (flowLabel ?? ctaLabel)}
          </ButtonText>
        </Button>
      </AppFooter>

      {/* The review, over the amount screen (operation.html 12, 14). */}
      <DsSheetHost
        visible={visible && reviewOpen}
        onClose={pending ? closePendingReview : closeReview}
        mode="sheet"
      >
        <Header chrome="transparent">
          <Topbar surface="transparent" layout="fluid">
            <TopbarTitle>{reviewTitle}</TopbarTitle>
            <TopbarTrailing>
              <IconButton
                icon="cross"
                variant="soft"
                accessibilityLabel={t("common.close")}
                disabled={pending && !canBackOut}
                onPress={pending ? closePendingReview : closeReview}
              />
            </TopbarTrailing>
          </Topbar>
        </Header>
        <Scroll>
          <View direction="column" align="stretch" gap="md" paddingTop="sm" paddingBottom="xl">
            <List>
              {reviewRows.map((row, index) => (
                <Fragment key={row.key}>
                  {index > 0 ? <ListSeparator /> : null}
                  <ListItem>
                    <ListItemTextMuted>{row.label}</ListItemTextMuted>
                    <ListItemText>{row.text}</ListItemText>
                    {row.suffix ? <ListItemTextSuffix>{row.suffix}</ListItemTextSuffix> : null}
                  </ListItem>
                </Fragment>
              ))}
            </List>
            {viaSwap ? (
              <SwapProviderNote
                action={
                  canShowRoutes && !routesShown ? (
                    <SwapRouteToggle
                      label={t("swap.route.showMore")}
                      onPress={() => setRoutesShown(true)}
                    />
                  ) : null
                }
              />
            ) : null}
            {canShowRoutes && routesShown ? (
              <SwapRouteChoices
                options={routeChoices}
                selectedId={swap.selectedId}
                // Confirmed: the reviewed route is the one running.
                onSelect={(id) => {
                  if (!pending) swap.selectQuote(id);
                }}
                onCollapse={() => setRoutesShown(false)}
              />
            ) : null}
          </View>
        </Scroll>
        <AppFooter canvas>
          {retryPrepare ? (
            <Text size="sm" muted align="center">
              {t(
                prepareFailed === "network"
                  ? "screen.MoveSheet.bitcoinNetworkUnreachable"
                  : prepareFailed === "in_flight"
                    ? "screen.MoveSheet.swapAlreadyRunning"
                    : "screen.MoveSheet.prepareTimedOut",
              )}
            </Text>
          ) : null}
          <RNView>
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              disabled={
                retryPrepare
                  ? false
                  : pending ||
                    preparing ||
                    overBalance ||
                    (btcTransfer && (!btcPriced || preparedBtc.preparing)) ||
                    (quoting ? !swap.selectedQuote?.executable : false)
              }
              accessibilityLabel={retryPrepare ? t("common.tryAgain") : verb}
              onPress={() => {
                if (retryPrepare) {
                  // Priced and prepared afresh; nothing of the last attempt ran.
                  setPrepareFailed(null);
                  swap.requote();
                  return;
                }
                setConfirming(true);
                if (quoting) {
                  // Prepared: this tap is the confirmation the order waits for.
                  backOutRef.current = false;
                  setBackOut("no");
                  consentRef.current?.confirm();
                  return;
                }
                if (btcTransfer) {
                  // Prepared: this tap is the confirmation the move waits for.
                  preparedBtc.consent?.confirm();
                  return;
                }
                void runTransfer();
              }}
            >
              {/* Being prepared says so; confirmed is the bare pending circle. */}
              {pending || preparing || (btcTransfer && (!btcPriced || preparedBtc.preparing)) ? (
                <ButtonIcon name="spinner" />
              ) : null}
              {pending ? null : retryPrepare ? (
                <ButtonText>{t("common.tryAgain")}</ButtonText>
              ) : (
                <ButtonText>
                  {preparing || (btcTransfer && (!btcPriced || preparedBtc.preparing))
                    ? t("component.SendReviewSheet.preparing")
                    : verb}
                </ButtonText>
              )}
            </Button>
            {pending || retryPrepare ? null : (
              <ReviewPasskeyOverlay
                consent={btcTransfer ? preparedBtc.consent : consentRef.current}
                state={btcTransfer ? preparedBtc.state : consent}
                label={verb}
              />
            )}
          </RNView>
        </AppFooter>
      </DsSheetHost>
    </DsSheetHost>
  );
};

export default MoveSheet;
