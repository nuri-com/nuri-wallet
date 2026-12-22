// @screen wallet.send
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";

import { Button, ButtonText, IconButton, Scroll, Text, View } from "@ds";

import { EUR_FLAG, USD_FLAG } from "../../../components/AmountDisplay";
import AmountKeypad from "../../../components/AmountKeypad";
import { useKeypadFit } from "../../../lib/useKeypadFit";
import DsSheetHost from "../../../components/DsSheetHost";
import SendAmountHero from "../../../components/send/SendAmountHero";
import SendFromRow from "../../../components/send/SendFromRow";
import { BASE_EURC } from "../../../config/network";
import { STABLECOIN_MIN_SEND_AMOUNT } from "../../../config/constants";
import { t } from "../../../lib/i18n";
import { paidAddressNote, paysAssumedBase } from "../../../lib/send/evmRecipientCheck";
import { evmDestination } from "../../../lib/addressBook/nuriContacts";
import { rememberNuriPayment } from "../../../services/addressBook/nuriContactSync";
import { isValidEvmAddress } from "../../../lib/validation";
import { fractionDigits, scannedAmountPrefill } from "../../../lib/amounts";
import { formatFiat } from "../../../lib/currency/displayFiat";
import { useFiatAmountInput } from "../../../lib/useFiatAmountInput";
import { sendTokenOnBase } from "../../../services/base/BaseTokenTransferService";
import { type ReviewConsent, isReviewConsentExpired } from "../../../services/auth/reviewConsent";
import { usePreparedReview } from "../../../components/send/usePreparedReview";
import { isUserCancelledAuth } from "../../../lib/support/isUserCancelledAuth";
import { EventBus } from "../../../services/events/AppEventBusService";
import { startSendInFlight } from "../../../services/money/announce";
import { emitTransactionsRefresh } from "../../../services/money/historyRefresh";

import type { WalletSendStablecoinProps } from "../../../types/wallet";
import { useAddressBookContacts } from "../../../components/AddressBookSuggestions";
import { savedContactFor } from "../../../lib/addressBook/contact";
import SendToTopbar from "../../../components/send/SendToTopbar";
import SendReviewSheet from "../../../components/send/SendReviewSheet";
import type { ReviewInput } from "../../../lib/send/reviewRows";
import { sendHeader } from "../../../lib/send/sendHeader";
import { acceptsWalletSend } from "../../addressBook/addressBookModel";
import { startMovePill } from "../../../services/wallet/CardTransferPill";
import { reportErrorToSupport } from "../../../lib/support/reportErrorToSupport";
import AppFooter from "../../../components/AppFooter";

type Props = WalletSendStablecoinProps;

const WalletSendStablecoinModal: React.FC<Props> = ({
  visible,
  onClose,
  onBack,
  prefilledAddress,
  prefilledAmount,
  maxStablecoinAvailable,
  token,
  onSuccess,
  person,
  replacedAddress,
  assumedBase,
  balanceOptions,
  balance,
  onPickBalance,
  saveContact,
}) => {
  // The field holds as many decimals as the token has (6 for USDC/EURC), so an
  // exact token amount can be typed, not only cents (#2174).
  const tokenDecimals = token?.decimals ?? BASE_EURC.decimals;
  const {
    amount,
    setAmount,
    handleChangeText,
    parsedAmount,
    exceedsBalance,
    isBelowMinimum,
    tooPrecise,
  } = useFiatAmountInput({
    maxAmount: maxStablecoinAvailable,
    minAmount: STABLECOIN_MIN_SEND_AMOUNT,
    decimals: tokenDecimals,
  });
  const [isRequesting, setIsRequesting] = useState(false);
  // A failed transfer used to only reach console.warn: the spinner stopped and
  // the user was left unable to tell "sent", "failed" and "still going" apart
  // (issue #893). On a money screen that silence is the worst of the three.
  // The failure is carried by the CTA alone — the raw error (an RPC rejection,
  // a revert string) is diagnostics, not something a user can act on.
  const [sendFailed, setSendFailed] = useState(false);
  // The review sheet over the amount step.
  const [reviewOpen, setReviewOpen] = useState(false);
  useEffect(() => {
    if (!visible) setReviewOpen(false);
  }, [visible]);
  const stableCode = token?.code === "USD" ? "USDC" : "EURC";
  // Every send reaches this screen with its recipient decided (the recipient
  // sheet, a scan, a contact, Send again) or as a card top-up.
  const recipient = (prefilledAddress ?? "").trim();
  // A short screen compacts the keypad before it scrolls.
  const keypadFit = useKeypadFit();
  // Exact scanned amount, as the QR wrote it. This exact string is what is
  // shown, reviewed and sent, never rounded or truncated in the background.
  // Cleared the moment the user edits the field: a manual entry is its own
  // intent.
  const [exactScannedAmount, setExactScannedAmount] = useState<string | null>(null);
  const amountEditable = !isRequesting;
  // The one string the figure shows, the review states and the transfer signs
  // (parseUnits gets it untouched, trailing dot stripped).
  const shownAmount = exactScannedAmount ?? amount;
  const sendAmount = shownAmount.replace(/\.$/, "");
  // More decimals than the token has cannot be sent as asked (parseUnits would
  // round them), so it blocks the CTA instead of being cut to fit.
  const amountTooPrecise = fractionDigits(sendAmount) > tokenDecimals;
  // Checked on the exact scan string so the CTA blocks on it too.
  const scannedExceedsBalance =
    exactScannedAmount != null &&
    maxStablecoinAvailable != null &&
    Number(exactScannedAmount) > maxStablecoinAvailable;
  const overBalance = exceedsBalance || scannedExceedsBalance;

  // Reset the amount once on open, pre-filling if provided. Must NOT depend on
  // amountEditable: the CTA toggles isRequesting (=> amountEditable), which would
  // re-fire this and blank the field mid-transfer.
  useEffect(() => {
    if (!visible) return;
    // A failure belongs to the attempt that produced it — reopening the sheet
    // must not greet the user with a stale "Try again".
    setSendFailed(false);
    // A scanned amount is always kept, even above the balance (#1486): the
    // field shows what the QR asked for and the CTA stays blocked with the
    // "exceeds balance" hint, instead of silently emptying the field.
    const prefill = scannedAmountPrefill(prefilledAmount, tokenDecimals);
    setExactScannedAmount(prefill.exact);
    setAmount(prefill.display);
    // No balance dependency: the prefill no longer depends on it, and a balance
    // refresh must not reset the recipient or an amount the user edited.
  }, [visible, prefilledAmount, setAmount, tokenDecimals]);

  const validAddress = useMemo(() => isValidEvmAddress(recipient), [recipient]);
  const acceptsSavedDestination = useMemo(
    () => acceptsWalletSend(token?.code === "USD" ? "USDC" : "EURC"),
    [token?.code],
  );
  // A recipient that is a saved contact shows by name (picked, scanned or pasted).
  const savedContacts = useAddressBookContacts(visible);
  const savedRecipient = useMemo(
    () => savedContactFor(savedContacts, recipient, acceptsSavedDestination),
    [savedContacts, recipient, acceptsSavedDestination],
  );

  // A manual keypad edit is its own intent — it drops the exact scan string.
  const handleDigit = (digit: string) => {
    if (!amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(amount + digit);
  };
  const handleDecimal = () => {
    if (!amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(`${amount}.`);
  };
  const handleDelete = () => {
    if (!amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(amount.slice(0, -1));
  };

  // `prepared`: the review runs this while it is read (see usePreparedReview):
  // the transfer is built and waits at its broadcast for the review's tap.
  const handleSend = async (prepared?: ReviewConsent) => {
    // The "Save as contact" attempt this send is confirmed with.
    const saveToken = saveContact?.token;
    const addr = recipient.trim();
    if (!addr) {
      console.log("[WalletSendStablecoinModal] Address missing");
      return;
    }
    if (!validAddress) {
      console.log("[WalletSendStablecoinModal] Invalid recipient address");
      return;
    }
    if (parsedAmount <= 0) {
      console.log("[WalletSendStablecoinModal] Invalid amount");
      return;
    }
    if (isBelowMinimum) {
      console.log("[WalletSendStablecoinModal] Amount below minimum");
      return;
    }
    if (amountTooPrecise) {
      console.log("[WalletSendStablecoinModal] Amount has more decimals than the token");
      return;
    }
    if (scannedExceedsBalance) {
      console.log("[WalletSendStablecoinModal] Exact scanned amount exceeds balance");
      return;
    }
    if (exceedsBalance) {
      console.log("[WalletSendStablecoinModal] Amount exceeds available balance");
      return;
    }

    if (prepared) {
      prepared.whenConfirmed().then(
        () => setIsRequesting(true),
        () => {},
      );
    } else {
      setIsRequesting(true);
    }
    setSendFailed(false);
    try {
      Keyboard.dismiss();
    } catch {}
    try {
      const sentAmount = parsedAmount;
      const { hash: txHash, confirmed } = await sendTokenOnBase({
        toAddress: addr as `0x${string}`,
        amount: sendAmount,
        tokenAddress: token?.address ?? BASE_EURC.address,
        tokenDecimals,
        // Never waits for the receipt: once the wallet signed and the
        // transfer is broadcast, the review lets go and the app may be
        // closed. The in-flight row carries it (a reverted one takes the
        // money back).
        awaitReceipt: false,
        ...(prepared ? { onBeforeBroadcast: () => prepared.given() } : {}),
      });

      if (!confirmed) {
        const fiat = token?.code === "USD" ? ("USD" as const) : ("EUR" as const);
        void startSendInFlight({
          id: txHash,
          rail: fiat === "USD" ? "dollar" : "wallet",
          amount: sentAmount,
        }).catch(() => {});
      }
      if (confirmed) {
        try {
          EventBus.emit("wallet:refresh");
          setTimeout(() => EventBus.emit("wallet:refresh"), 4000);
          EventBus.emit("transactions:refresh");
          setTimeout(() => EventBus.emit("transactions:refresh"), 4000);
        } catch {}
      } else {
        // Broadcast, not mined yet: the history still reads again, so the
        // send shows as soon as a scan lists it (#2192).
        emitTransactionsRefresh();
        try {
          EventBus.emit("wallet:pendingTransfer", {
            amountFiat: sentAmount,
            // Which of the two balances at this address paid. Without it a
            // dollar send was listed on the euro rail, as euros.
            fiat: token?.code === "USD" ? "USD" : "EUR",
            txHash,
            to: addr,
            source: "base-mainnet",
            createdAt: new Date().toISOString(),
          });
          // Broadcast is enough to re-read: the balance store holds the
          // optimistic debit until the chain agrees.
          EventBus.emit("wallet:refresh");
        } catch {}
      }

      // Paid a Nuri user by username: they join the address book (#1770).
      const paidUsername = person?.nuriUsername;
      if (paidUsername) {
        void rememberNuriPayment(paidUsername, [evmDestination(addr)]).catch(() => {});
      }

      // The status pill reports it: Completed when it confirmed, else
      // Processing until its receipt, then Completed or failed.
      startMovePill().settleByRows(confirmed ? null : txHash);
      try {
        onSuccess?.({
          amount: sentAmount,
          txHash,
          confirmed,
          ...(saveToken != null ? { saveToken } : {}),
        });
      } catch {}
    } catch (err) {
      // The review was closed, or its preparation went stale: nothing was sent.
      if (prepared && (isUserCancelledAuth(err) || isReviewConsentExpired(err))) return;
      const msg = err instanceof Error ? err.message : "Failed to submit EUR transfer";
      console.warn("[WalletSendStablecoinModal] Transfer error:", msg);
      setSendFailed(true);
      void reportErrorToSupport({
        error: err,
        userMessage: "I tried to send a transfer and it did not work.",
      }).catch(() => {});
    } finally {
      setIsRequesting(false);
    }
  };

  const isCtaDisabled =
    isRequesting ||
    !validAddress ||
    parsedAmount <= 0 ||
    overBalance ||
    isBelowMinimum ||
    amountTooPrecise;

  // The token decides the code: a USDC send must not render "EUR". No token is
  // the euro send (BASE_EURC), stated in the currency it moves — never the
  // display currency. The title names the Cash balance the user picked
  // (Euro / Dollar), not the token or its network.
  const currencySymbol = token?.symbol ?? "EUR";
  const assetLabel = t(
    token?.code === "USD" ? "screen.HomeScreen.railDollar" : "screen.HomeScreen.railEuro",
  );
  const sourceFlag = token?.code === "USD" ? USD_FLAG : EUR_FLAG;
  const currencyGlyph = token?.code === "USD" ? "$" : "\u20ac";
  const fiatCode = token?.code === "USD" ? ("USD" as const) : ("EUR" as const);
  const recipientPerson =
    person ??
    (savedRecipient
      ? { name: savedRecipient.label, nuriUsername: savedRecipient.nuriUsername }
      : null);
  // #1897: the username paid at another address than the one scanned or saved
  // for it. Compared here against the address actually paid, so the note holds
  // whatever picked it. Neutral: a user's Safe and EOA are both theirs.
  const replacedNote = paidAddressNote(replacedAddress, recipient);
  // #2173: a plain 0x... of no Nuri user is paid on Base; say so before the review.
  const baseWarning = paysAssumedBase(assumedBase, recipient);
  const sendToHeader = sendHeader({
    person: recipientPerson,
    identifier: recipient || null,
  });
  // A send to someone is reviewed on a sheet first. The token arrives whole
  // (the gas is dripped to the wallet, not taken from the amount), so the
  // review says "No fee".
  const reviewable = !sendFailed;
  const review: ReviewInput = {
    to: {
      kind: "person",
      name: sendToHeader.name,
      detail: sendToHeader.detail,
      // The address itself, unless a handle names it.
      address: sendToHeader.detail?.startsWith("@") ? null : recipient || null,
    },
    // The exact token amount that is signed, with its fiat value after it.
    send: {
      text: `${sendAmount} ${stableCode}`,
      suffix: `\u2248 ${formatFiat(Number(sendAmount), fiatCode, { style: "glyph" })}`,
    },
    receive: "same",
  };
  const closeButton = (
    <IconButton
      icon="cross"
      variant="soft"
      accessibilityLabel={t("common.close")}
      onPress={onClose}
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

  // Amount-step only. The recipient step has its own hint (recipientHint) and
  // owns the address message — carrying it here too printed it twice.
  const amountHint =
    !overBalance && recipient.length > 0 && !validAddress
      ? t("screen.WalletSendStablecoinModal.invalidAddressError")
      : null;
  // A digit past the token's decimals is refused, and a scan with more is
  // blocked: either way the screen says why.
  const precisionHint =
    tooPrecise || amountTooPrecise
      ? t("screen.WalletSendStablecoinModal.tooManyDecimals", {
          symbol: stableCode,
          decimals: tokenDecimals,
        })
      : null;

  // A failed attempt only relabels the CTA: still the same button, still the
  // same tap, so retrying costs the user nothing to figure out.
  const ctaLabel = isRequesting
    ? t("screen.WalletSendStablecoinModal.loadingLabel")
    : overBalance
      ? t("screen.WalletSendStablecoinModal.exceedsBalanceHint")
      : isBelowMinimum && parsedAmount > 0
        ? t("screen.WalletSendStablecoinModal.minimumLabel", {
            symbol: currencySymbol,
            amount: STABLECOIN_MIN_SEND_AMOUNT,
          })
        : sendFailed
          ? t("screen.WalletSendStablecoinModal.tryAgainLabel")
          : // Reviewed first, so the button says Review before an amount is
            // in too (it read Send at zero, unlike every other amount screen).
            reviewable
            ? t("component.SendReviewSheet.review")
            : t("screen.WalletSendStablecoinModal.sendLabel");

  // The failure state is carried by the label alone, so the accessible name has
  // to carry it too — otherwise assistive tech announces "Send EUR" on a button
  // that is really a retry.
  const ctaA11yLabel =
    sendFailed && !isRequesting
      ? t("screen.WalletSendStablecoinModal.tryAgainLabel")
      : t("screen.WalletSendStablecoinModal.sendA11yLabel", { symbol: token?.code ?? "EUR" });

  const reviewShown = visible && reviewable && reviewOpen;
  const handleSendRef = useRef(handleSend);
  handleSendRef.current = handleSend;
  const prepared = usePreparedReview({
    active: reviewShown && !isCtaDisabled,
    shown: reviewShown,
    subject: `${recipient.trim()}|${sendAmount}|${token?.code ?? "EUR"}`,
    start: (consent) => handleSendRef.current(consent),
    onGiveUp: () => setReviewOpen(false),
  });

  return (
    <>
      <DsSheetHost visible={visible} onClose={onClose} mode="full">
        {/* The top bar says who is paid. */}
        <SendToTopbar
          header={sendToHeader}
          leading={backButton}
          trailing={backButton ? null : closeButton}
        />

        <Scroll ref={keypadFit.scrollRef} onLayout={keypadFit.onViewportLayout}>
          <View
            onLayout={keypadFit.onContentLayout}
            direction="column"
            align="stretch"
            justify="between"
            gap="lg"
            paddingX="lg"
            paddingBottom={keypadFit.compact ? "sm" : "lg"}
            fill="grow"
          >
            {recipientPerson && replacedNote ? (
              <Text size="sm" muted align="center">
                {t("screen.WalletSendStablecoinModal.addressReplaced", replacedNote)}
              </Text>
            ) : null}
            {baseWarning ? (
              <Text size="sm" muted align="center">
                {t("screen.WalletSendStablecoinModal.assumedBase")}
              </Text>
            ) : null}

            {
              // The figure and which balance pays (operation.html 1).
              <SendAmountHero
                onSpare={keypadFit.onSpare}
                figure={`${currencyGlyph} ${shownAmount || "0.00"}`}
                figureA11y={`${shownAmount || "0"} ${stableCode}`}
                from={
                  <SendFromRow
                    options={balanceOptions}
                    current={balance ?? (token?.code === "USD" ? "dollar" : "wallet")}
                    fallback={{ label: assetLabel, image: sourceFlag }}
                    disabled={isRequesting}
                    onPick={onPickBalance}
                  />
                }
                message={
                  precisionHint
                    ? { text: precisionHint, tone: "alert" }
                    : amountHint
                      ? { text: amountHint, tone: "info" }
                      : null
                }
              />
            }

            <View direction="column" align="stretch" justify="end" gap="lg">
              <AmountKeypad
                compact={keypadFit.compact}
                onLayout={keypadFit.onKeypadLayout}
                onDigit={handleDigit}
                onDecimal={handleDecimal}
                onDelete={handleDelete}
              />
            </View>
          </View>
        </Scroll>

        <AppFooter>
          <Button
            size="lg"
            variant="solid"
            accent="lilac"
            disabled={isCtaDisabled}
            onPress={() => {
              if (reviewable) {
                setReviewOpen(true);
                return;
              }
              void handleSend();
            }}
            accessibilityLabel={
              reviewable && !isCtaDisabled ? t("component.SendReviewSheet.review") : ctaA11yLabel
            }
          >
            <ButtonText>
              {reviewable && !isCtaDisabled ? t("component.SendReviewSheet.review") : ctaLabel}
            </ButtonText>
          </Button>
        </AppFooter>
      </DsSheetHost>
      <SendReviewSheet
        visible={reviewShown}
        onClose={() => setReviewOpen(false)}
        review={review}
        busy={isCtaDisabled && !isRequesting}
        pending={isRequesting || prepared.confirmed}
        preparing={prepared.preparing}
        consent={prepared.consent}
        consentState={prepared.state}
        // The transfer is prepared and waits for exactly this tap.
        onConfirm={() => prepared.consent?.confirm()}
      />
    </>
  );
};

export default WalletSendStablecoinModal;
