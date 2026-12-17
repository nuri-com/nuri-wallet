// @screen wirex.cardDetails
// Wirex card + bank details reveal. DS sheet with ListAction reveal rows.
// Composition: card actions (freeze, daily spending limit) are rows under the
// list, and the limit editor is an in-sheet sub-page with a back chevron.
// Tabs: Card (PAN / expiry / CVV + actions) and Bank, showing only the fields
// that are present. Bank details are grouped per rail (EUR SEPA, GBP UK Faster
// Payments, SWIFT) behind a select, so the fields of one rail are never read as
// another's.
// SECURITY: card number, expiry and CVV are drawn by Wirex's PCI SDK inside
// its own rows (#2070) and never reach this component.
import type React from "react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyToClipboard } from "../../lib/copyToClipboard";
import {
  Alert,
  AlertButton,
  AlertIcon,
  Button,
  ButtonText,
  Header,
  type IconName,
  IconButton,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  ListSeparator,
  NuriIcon,
  Scroll,
  SelectField,
  SelectFieldAvatar,
  SelectFieldChevron,
  SelectFieldLabel,
  SelectFieldValue,
  Text,
  Topbar,
  TopbarLeading,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import ChoiceSheet from "../../components/ChoiceSheet";
import DsSheetHost from "../../components/DsSheetHost";
import WirexCardSecretRows from "../../components/wirex/WirexCardSecretRows";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";
import { detailsSheetPage, mayRevealCardSecrets } from "../../lib/wirex/accountBlocked";
import {
  activeBankDetailRail,
  type BankDetailRail,
  bankDetailRails,
} from "../../lib/wirex/bankDetailRails";
import { cardTabHolderName, cardTabOffersIssueOnly } from "../../lib/wirex/cardState";
import type { SwiftBankDetails } from "../../lib/wirex/swiftAccount";
import { formatSortCodeInput } from "../../lib/wirex/ukPayments";
import { type WirexCardLimit, wirexService } from "../../services/wirex/WirexService";
import WirexCardLimitEditor from "./WirexCardLimitEditor";
import WirexCloseCardConfirm from "./WirexCloseCardConfirm";
import AppFooter from "../../components/AppFooter";

type WirexDetailsTab = "card" | "bank";
type ActivePage = "details" | "limit" | "close";

type Props = {
  visible: boolean;
  onClose: () => void;
  initialTab?: WirexDetailsTab;
  loading?: boolean;
  // The card whose number, expiry and CVV the SDK rows show; null shows none
  // (bank tab, frozen card, or not requested yet).
  revealCardId?: string | null;
  // The SDK rows could not show anything.
  onRevealFailed?: (reason: string) => void;
  // The KYC'd name on the card / IBAN. Shown unmasked: it is not a secret, and
  // not knowing the exact spelling is what makes online checkouts fail.
  holderName?: string | null;
  iban: string | null;
  bic: string | null;
  // The UK account next to the IBAN (UK residents only); omitted or null
  // when there is none.
  sortCode?: string | null;
  accountNumber?: string | null;
  // The SWIFT receiving account for wires from abroad (#264); omitted or null
  // when there is none or the account is blocked.
  swiftBank?: SwiftBankDetails | null;
  wallet: string | null;
  cardId: string | null;
  isFrozen: boolean | null;
  // The account was blocked by the partner bank. When true the sheet shows only
  // the block notice — no IBAN/BIC row, no card rows, no issue/close CTA. The
  // parent already withholds iban/bic/onIssueNewCard; this gate makes the sheet
  // render nothing but the notice regardless of what it is handed.
  isAccountBlocked?: boolean;
  freezeBusy?: boolean;
  freezeError?: boolean;
  onToggleFreeze?: () => void;
  // Issues an ADDITIONAL virtual card. Omitted → the CTA is not offered.
  onIssueNewCard?: () => void;
  issueBusy?: boolean;
  // PERMANENTLY closes the card this sheet is showing. Omitted → not offered.
  // Only ever called from the confirm page below.
  onCloseCard?: () => void;
  // Close attempt failed. Separate from freezeError so a failed close never
  // surfaces as an error on the details page (and vice versa).
  closeError?: boolean;
  // Asks the parent to show card number, expiry and CVV. Fired once when the
  // Card tab is shown without them (e.g. the modal was opened on the Bank tab).
  onRequestReveal?: () => void;
  // Manual "Add to Apple Wallet" (iOS; Wirex has no in-app provisioning).
  // Omitted → not offered. The Card tab keeps its own header button and does not
  // pass this; screens without that header get the row on the Card tab instead.
  onAddToWallet?: () => void;
  // Pin the sheet to `initialTab` and hide the segmented control. The unified
  // home lists IBAN and VISA as their OWN rows, so each one opens the side it
  // is about — switching between them there would contradict the row you tapped.
  lockTab?: boolean;
};

type DetailRow = {
  key: string;
  icon: IconName;
  title: string;
  subtitle?: string;
  trailIcon?: IconName;
  onPress?: () => void;
  /** What a screen reader says, when neither the label nor the value alone names the row. */
  accessibilityLabel?: string;
};

const CARD_SECRET_FIELDS = ["pan", "expiry", "cvv"] as const;

const railLabel = (rail: BankDetailRail): string =>
  rail === "sepa"
    ? t("screen.WirexCard.railSepa")
    : rail === "uk"
      ? t("screen.WirexCard.railUk")
      : t("screen.WirexCard.railSwift");

const WirexCardDetailsModal: React.FC<Props> = ({
  visible,
  onClose,
  initialTab,
  loading,
  revealCardId,
  onRevealFailed,
  holderName,
  iban,
  bic,
  sortCode,
  accountNumber,
  swiftBank,
  wallet,
  cardId,
  isFrozen,
  isAccountBlocked,
  freezeBusy,
  freezeError,
  onToggleFreeze,
  onIssueNewCard,
  issueBusy,
  onCloseCard,
  closeError,
  onRequestReveal,
  onAddToWallet,
  lockTab,
}) => {
  const [tab, setTab] = useState<WirexDetailsTab>(initialTab ?? "card");
  const [requestedPage, setPage] = useState<ActivePage>("details");
  const page = detailsSheetPage(requestedPage, Boolean(isAccountBlocked));
  const [limit, setLimit] = useState<WirexCardLimit | null>(null);
  const [pickedRail, setPickedRail] = useState<BankDetailRail | null>(null);
  const [railPickerOpen, setRailPickerOpen] = useState(false);

  const loadLimit = useCallback(async () => {
    if (!wallet || !cardId) return;
    try {
      setLimit(await wirexService.getCardLimits(wallet, cardId));
    } catch {
      setLimit(null); // row falls back to the plain label; the editor still works
    }
  }, [wallet, cardId]);

  useEffect(() => {
    if (visible) {
      setTab(initialTab ?? "card");
      setPage("details");
      setPickedRail(null);
      setRailPickerOpen(false);
      void loadLimit();
    }
  }, [visible, initialTab, loadLimit]);

  const handleClose = () => {
    onClose();
  };

  // Shown only for the card this sheet is about, and only while it may be
  // revealed (a blocked account never gets here: see mayRevealCardSecrets).
  const showCardSecrets = Boolean(revealCardId && revealCardId === cardId);

  const cardItems = useMemo(() => {
    const list: DetailRow[] = [];
    // First row on the tab: at an online checkout the name is asked for before
    // the number, and it is the field users cannot guess (Wirex holds no middle
    // name, so whatever is here is the complete name to type).
    // Gated on the card like every other row here (see cardTabHolderName).
    const cardHolder = cardTabHolderName(cardId, holderName);
    if (cardHolder) {
      list.push({
        key: "holder",
        icon: "card",
        title: cardHolder,
        subtitle: t("screen.WirexCard.cardHolderLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(cardHolder),
      });
    }
    return list;
  }, [cardId, holderName]);

  // Daily-limit row value, e.g. "€8000".
  const daily = limit?.daily_limit;
  const limitValue =
    typeof daily === "number" && daily >= 0
      ? (limit?.currency ?? "EUR") === "EUR"
        ? `EUR ${Math.round(daily)}`
        : `${limit?.currency} ${Math.round(daily)}`
      : null;

  // Only rails whose details exist; the select shows only with two or more.
  const bankRails = useMemo(
    () => bankDetailRails({ iban, sortCode, accountNumber, swiftBank }),
    [iban, sortCode, accountNumber, swiftBank],
  );
  const activeRail = activeBankDetailRail(bankRails, pickedRail);

  const bankItems = useMemo(() => {
    const list: DetailRow[] = [];
    // Same name, different question: a SEPA sender has to match the holder on
    // the account, so the Bank tab must answer it without a detour to Card.
    if (holderName) {
      list.push({
        key: "accountHolder",
        icon: "bank",
        title: holderName,
        subtitle: t("screen.WirexCard.accountHolderLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(holderName),
      });
    }
    if (activeRail === "sepa" && iban) {
      list.push({
        key: "iban",
        icon: "bank",
        title: iban,
        subtitle: t("screen.WirexCard.ibanLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(iban),
      });
    }
    if (activeRail === "sepa" && bic) {
      list.push({
        key: "bic",
        icon: "bank",
        title: bic,
        subtitle: t("screen.WirexCard.bicLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(bic),
      });
    }
    // A UK sender pays the UK account by sort code and account number.
    if (activeRail === "uk" && sortCode && accountNumber) {
      list.push({
        key: "sortCode",
        icon: "bank",
        title: formatSortCodeInput(sortCode),
        subtitle: t("screen.WirexCard.sortCodeLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(sortCode),
      });
      list.push({
        key: "accountNumber",
        icon: "bank",
        title: accountNumber,
        subtitle: t("screen.WirexCard.accountNumberLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(accountNumber),
      });
    }
    // A sender abroad wires to the SWIFT account: its own account number and
    // SWIFT code, plus the reference Wirex needs to route it when it sets one.
    if (activeRail === "swift" && swiftBank) {
      const currency = swiftBank.currency ? ` (${swiftBank.currency})` : "";
      list.push({
        key: "swiftAccount",
        icon: "bank",
        title: swiftBank.accountNumber,
        subtitle: `${t("screen.WirexCard.swiftAccountLabel")}${currency}`,
        trailIcon: "copy",
        onPress: () => void copyToClipboard(swiftBank.accountNumber),
      });
      // The wire's beneficiary is the name Wirex holds on the SWIFT row. Only
      // shown when it is not the profile name already listed at the top.
      const swiftHolder = swiftBank.accountHolder;
      if (swiftHolder && swiftHolder.toLowerCase() !== (holderName ?? "").trim().toLowerCase()) {
        list.push({
          key: "swiftAccountHolder",
          icon: "bank",
          title: swiftHolder,
          subtitle: `${t("screen.WirexCard.accountHolderLabel")} (SWIFT)`,
          trailIcon: "copy",
          onPress: () => void copyToClipboard(swiftHolder),
        });
      }
      list.push({
        key: "swiftCode",
        icon: "bank",
        title: swiftBank.bic,
        subtitle: t("screen.WirexCard.swiftCodeLabel"),
        trailIcon: "copy",
        onPress: () => void copyToClipboard(swiftBank.bic),
      });
      const reference = swiftBank.reference;
      if (reference) {
        list.push({
          key: "swiftReference",
          icon: "bank",
          title: reference,
          subtitle: t("screen.WirexCard.swiftReferenceLabel"),
          trailIcon: "copy",
          onPress: () => void copyToClipboard(reference),
        });
      }
    }
    return list;
  }, [activeRail, holderName, iban, bic, sortCode, accountNumber, swiftBank]);

  // Card actions (freeze, daily limit) live under the list as rows. They only
  // need the card id — shown even when the secrets reveal failed, so the user
  // can always freeze the card.
  const showFreezeRow = Boolean(cardId && onToggleFreeze && isFrozen !== null);
  const limitRow: DetailRow | null = cardId
    ? {
        key: "limit",
        icon: "settings",
        title: limitValue ?? t("screen.CardLimitModal.title"),
        subtitle: limitValue ? t("screen.CardScreen.dailyLimitTitle") : undefined,
        trailIcon: "chevron-right",
        onPress: () => setPage("limit"),
      }
    : null;

  // Add-to-Wallet is an action on the card in hand, so it sits with the limit
  // row rather than in the footer — that slot holds ONE primary CTA (issue /
  // order / the close confirm), and a second button there has no room.
  const addToWalletRow: DetailRow | null =
    cardId && onAddToWallet
      ? {
          key: "addToWallet",
          icon: "wallet",
          title: t("screen.CardScreen.addToAppleWallet"),
          trailIcon: "chevron-right",
          onPress: onAddToWallet,
        }
      : null;

  // With no card there is nothing to reveal, freeze or limit — but issuing one is
  // still an action about the Card tab, and without the tab the footer CTA (gated
  // on it) would be unreachable. That is the only route left when the account's
  // last card was closed.
  const offersIssueOnly = cardTabOffersIssueOnly(cardId, Boolean(onIssueNewCard));
  const hasCardTabContent =
    cardItems.length > 0 ||
    showCardSecrets ||
    showFreezeRow ||
    limitRow !== null ||
    addToWalletRow !== null ||
    offersIssueOnly;
  const tabs = useMemo(() => {
    const list: { value: WirexDetailsTab; label: string }[] = [];
    if (hasCardTabContent) list.push({ value: "card", label: t("screen.WirexCard.tabCard") });
    if (bankItems.length) list.push({ value: "bank", label: t("screen.WirexCard.tabBank") });
    return list;
  }, [hasCardTabContent, bankItems.length]);

  // Locked: the caller's tab wins outright, even if that side has no rows yet
  // (a pending IBAN still belongs on the bank side, not silently on the card).
  const activeTab = lockTab
    ? (initialTab ?? "card")
    : tabs.some((x) => x.value === tab)
      ? tab
      : (tabs[0]?.value ?? "card");
  // The limit and add-to-wallet rows are shaped like the reveal rows (icon +
  // label + affordance), so they render inside the same list, close card last;
  // only the freeze alert sits below.
  // Closing the card for good is a quiet last row, not the footer button: on a
  // details screen a big bottom button reads as "close this screen" (#2090).
  // The row only opens the confirm page; the confirm acts.
  const closeRow: DetailRow | null =
    cardId && onCloseCard && !isAccountBlocked
      ? {
          key: "close",
          icon: "cross-circle",
          title: t("screen.WirexCard.close.title"),
          subtitle: t("screen.WirexCard.close.rowHint"),
          // The hint alone would be announced as the row's name: say the action first.
          accessibilityLabel: `${t("screen.WirexCard.close.title")}, ${t("screen.WirexCard.close.rowHint")}`,
          trailIcon: "chevron-right",
          onPress: () => setPage("close"),
        }
      : null;
  const cardTabRows = [...cardItems, limitRow, addToWalletRow, closeRow].filter(
    (row): row is DetailRow => row !== null,
  );
  const items = activeTab === "card" ? cardTabRows : bankItems;

  const hasCardSecrets = showCardSecrets;
  // Frozen cards can't reveal secrets (Wirex 400s), so the Card tab shows only
  // the freeze + limit rows plus a hint to unfreeze.
  const showFrozenRevealHint = activeTab === "card" && isFrozen === true && !hasCardSecrets;

  // Drive the reveal fetch when the Card tab is shown with no secrets yet — e.g.
  // the modal was opened on the Bank tab and the user switched to Card. Fired
  // once per open (ref guard) and only for an unfrozen card that isn't already
  // loading. Reset when the modal closes.
  const requestedRevealRef = useRef(false);
  useEffect(() => {
    if (!visible) {
      requestedRevealRef.current = false;
      return;
    }
    if (
      activeTab === "card" &&
      mayRevealCardSecrets(Boolean(isAccountBlocked), cardId) &&
      !hasCardSecrets &&
      loading !== true &&
      isFrozen !== true &&
      !requestedRevealRef.current
    ) {
      requestedRevealRef.current = true;
      onRequestReveal?.();
    }
  }, [
    visible,
    activeTab,
    isAccountBlocked,
    cardId,
    hasCardSecrets,
    loading,
    isFrozen,
    onRequestReveal,
  ]);

  // Static heading — the current limit renders once, inside the page.
  const title =
    page === "limit"
      ? t("screen.CardLimitModal.title")
      : page === "close"
        ? t("screen.WirexCard.close.title")
        : t("screen.WirexCard.detailsTitle");

  const renderRows = (rows: DetailRow[]) => (
    <List>
      {rows.map((row, index) => (
        <Fragment key={row.key}>
          {index > 0 ? <ListSeparator /> : null}
          <ListAction
            accessibilityLabel={row.accessibilityLabel ?? row.subtitle ?? row.title}
            onPress={row.onPress}
          >
            <ListActionLeadingAvatar name={row.icon} variant="outline" />
            <ListActionText>{row.title}</ListActionText>
            {row.subtitle ? <ListActionTextMuted>{row.subtitle}</ListActionTextMuted> : null}
            {row.trailIcon ? <ListActionTrailIcon name={row.trailIcon} /> : null}
          </ListAction>
        </Fragment>
      ))}
    </List>
  );

  const showIssueCta =
    page === "details" && !loading && activeTab === "card" && !!onIssueNewCard && !isAccountBlocked;
  // The confirm itself sits in the footer, where every full-screen sheet puts its
  // primary action.
  // A block forces `page` back to details, so an open confirm loses its CTA too.
  const showCloseCta = page === "close" && !!onCloseCard;

  return (
    <DsSheetHost visible={visible} onClose={handleClose} mode="full">
      <Header safeAreaTop chrome="canvas">
        {/* `centered` on the close page only: leading + trailing take equal
            lanes there, so the hugging title lands dead centre between the back
            and close buttons. The other pages keep `fluid` (growable title lane). */}
        <Topbar surface="transparent" layout={page === "close" ? "centered" : "fluid"}>
          {/* The chevron is only ever a step back INSIDE this sheet (limit and
              close pages). Leaving the sheet is the cross, top right, on every
              page — the one dismiss affordance every sheet in the app shows. */}
          {page !== "details" ? (
            <TopbarLeading>
              <IconButton
                icon="chevron-left"
                variant="soft"
                accessibilityLabel={t("common.back")}
                onPress={() => setPage("details")}
              />
            </TopbarLeading>
          ) : null}
          <TopbarTitle>{title}</TopbarTitle>
          <TopbarTrailing>
            <IconButton
              icon="cross"
              variant="soft"
              accessibilityLabel={t("common.close")}
              onPress={handleClose}
            />
          </TopbarTrailing>
        </Topbar>
      </Header>

      <Scroll safeAreaBottom={!showIssueCta && !showCloseCta}>
        {/* The content column is full-bleed and each non-list child carries its
            own paddingX: List + ListAction already inset their rows by 18pt, so
            nesting the list in a lg-padded column pushed every row to 36pt while
            the tabs and the alert sat at 18pt. Same shape as ActivitySheet/FAQModal. */}
        <View direction="column" align="stretch" gap="lg" paddingBottom="lg">
          {page === "limit" ? (
            <View paddingX="lg">
              <WirexCardLimitEditor cardId={cardId} limit={limit} onRefresh={loadLimit} />
            </View>
          ) : page === "close" ? (
            <View paddingX="lg">
              <WirexCloseCardConfirm error={closeError} />
            </View>
          ) : isAccountBlocked ? (
            // Blocked account: one plain sentence, nothing else. No IBAN/BIC
            // row, no card rows, no issue/close CTA — a blocked account must not
            // look like it can receive money or mint a card.
            <View paddingX="lg">
              <Text size="md" muted align="center">
                {t("screen.WirexCard.blockedNotice")}
              </Text>
            </View>
          ) : loading ? (
            <View direction="column" align="center" paddingY="xl">
              <Spinner />
            </View>
          ) : (
            <>
              {tabs.length > 1 && !lockTab ? (
                // Segmented control composed from DS Buttons: selected = solid,
                // unselected = soft.
                <View direction="row" gap="sm" distribute="even" paddingX="lg">
                  {tabs.map((x) => (
                    <Button
                      key={x.value}
                      size="sm"
                      variant={activeTab === x.value ? "solid" : "soft"}
                      onPress={() => setTab(x.value)}
                      accessibilityLabel={x.label}
                    >
                      <ButtonText>{x.label}</ButtonText>
                    </Button>
                  ))}
                </View>
              ) : null}
              {showFrozenRevealHint ? (
                <View paddingX="lg">
                  <Text size="md" muted align="center">
                    {t("screen.WirexCard.frozenRevealHint")}
                  </Text>
                </View>
              ) : null}
              {/* Number, expiry and CVV in a card of their own, above the
                  name: Wirex's SDK draws them and they cannot take the shape
                  of the DS rows below. */}
              {activeTab === "card" && showCardSecrets && cardId ? (
                <View paddingX="lg">
                  <WirexCardSecretRows
                    cardId={cardId}
                    fields={CARD_SECRET_FIELDS}
                    onFailed={(reason) => onRevealFailed?.(reason)}
                  />
                </View>
              ) : null}
              {activeTab === "bank" && activeRail ? (
                <View paddingX="lg">
                  {bankRails.length > 1 ? (
                    <SelectField
                      size="md"
                      onPress={() => setRailPickerOpen(true)}
                      accessibilityLabel={t("screen.WirexCard.railPickerLabel")}
                      accessibilityValue={railLabel(activeRail)}
                    >
                      <SelectFieldLabel>{t("screen.WirexCard.railPickerLabel")}</SelectFieldLabel>
                      <SelectFieldAvatar name="bank" variant="solid" accent="lilac" />
                      <SelectFieldValue>{railLabel(activeRail)}</SelectFieldValue>
                      <SelectFieldChevron name="caret-down" />
                    </SelectField>
                  ) : (
                    // One rail: nothing to pick, its label names the details below.
                    <Text size="md" emphasis>
                      {railLabel(activeRail)}
                    </Text>
                  )}
                </View>
              ) : null}
              {items.length ? renderRows(items) : null}
              {activeTab === "bank" && iban ? (
                // Wirex only credits SEPA transfers sent from an account in the
                // holder's own name; anything else bounces. A soft card rather
                // than an Alert: the Alert message is one line and would cut
                // the sentence off.
                <View paddingX="lg">
                  <View
                    variant="soft"
                    radius="md"
                    paddingX="lg"
                    paddingY="md"
                    direction="row"
                    align="center"
                    gap="md"
                  >
                    <NuriIcon name="bank" />
                    <View direction="column" fill="grow-shrink">
                      <Text size="sm" muted>
                        {t("screen.WirexCard.ownNameDepositsOnly")}
                      </Text>
                    </View>
                  </View>
                </View>
              ) : null}
              {activeTab === "card" && showFreezeRow ? (
                <View paddingX="lg">
                  {isFrozen === true ? (
                    <Alert variant="soft" accent="orange">
                      <AlertIcon name="warning-circle" />
                      {t("screen.WirexCard.frozenAlert")}
                      <AlertButton
                        accessibilityLabel={t("actions.card.unfreeze")}
                        disabled={freezeBusy}
                        onPress={() => onToggleFreeze?.()}
                      >
                        {t("actions.card.unfreeze")}
                      </AlertButton>
                    </Alert>
                  ) : (
                    // Mirror of the frozen-state Alert above: state text + a real
                    // button, so the freeze action reads as actionable (list rows
                    // stay reserved for data).
                    <Alert variant="soft" accent="neutral">
                      <AlertIcon name="card" />
                      {t("screen.WirexCard.activeAlert")}
                      <AlertButton
                        accessibilityLabel={t("actions.card.freeze")}
                        disabled={freezeBusy}
                        onPress={() => onToggleFreeze?.()}
                      >
                        {t("actions.card.freeze")}
                      </AlertButton>
                    </Alert>
                  )}
                </View>
              ) : null}
              {freezeError ? (
                <View paddingX="lg">
                  <Text size="md" muted align="center">
                    {t("screen.WirexCard.actionError")}
                  </Text>
                </View>
              ) : null}
            </>
          )}
        </View>
      </Scroll>

      {showIssueCta || showCloseCta ? (
        <AppFooter>
          {showCloseCta ? (
            <Button
              size="lg"
              variant="solid"
              accent="orange"
              disabled={freezeBusy}
              onPress={() => onCloseCard?.()}
              accessibilityLabel={t("screen.WirexCard.close.confirm")}
            >
              <ButtonText>{t("screen.WirexCard.close.confirm")}</ButtonText>
            </Button>
          ) : null}
          {showIssueCta ? (
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              disabled={issueBusy}
              onPress={onIssueNewCard}
              accessibilityLabel={t("screen.WirexCard.issueNewCard")}
            >
              <ButtonText>{t("screen.WirexCard.issueNewCard")}</ButtonText>
            </Button>
          ) : null}
        </AppFooter>
      ) : null}
      {/* The rail list stacks over this sheet in the app's overlay. */}
      <ChoiceSheet<BankDetailRail>
        visible={visible && railPickerOpen && bankRails.length > 1}
        onClose={() => setRailPickerOpen(false)}
        title={t("screen.WirexCard.railPickerLabel")}
        items={bankRails.map((rail) => ({
          key: rail,
          icon: "bank",
          accent: "lilac",
          label: railLabel(rail),
        }))}
        onSelect={(rail) => {
          setPickedRail(rail);
          setRailPickerOpen(false);
        }}
      />
    </DsSheetHost>
  );
};

export default WirexCardDetailsModal;
