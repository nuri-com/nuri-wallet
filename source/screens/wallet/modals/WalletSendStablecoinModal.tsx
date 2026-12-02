// @screen wallet.send
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";

import { Button, ButtonText, IconButton, Scroll, Text, View } from "@ds";

import { EUR_FLAG, USD_FLAG } from "../../../components/AmountDisplay";
import { groupCount } from "../../../lib/formatting";
import AmountKeypad from "../../../components/AmountKeypad";
import { useKeypadFit } from "../../../lib/useKeypadFit";
import DsSheetHost from "../../../components/DsSheetHost";
import SendAmountHero from "../../../components/send/SendAmountHero";
import SendFromRow from "../../../components/send/SendFromRow";
import { BASE_EURC } from "../../../config/network";
import { STABLECOIN_MIN_SEND_AMOUNT } from "../../../config/constants";
import { t } from "../../../lib/i18n";
import { paidAddressNote } from "../../../lib/send/evmRecipientCheck";
import { evmDestination } from "../../../lib/addressBook/nuriContacts";
import { rememberNuriPayment } from "../../../services/addressBook/nuriContactSync";
import { isValidEvmAddress } from "../../../lib/validation";
import { scannedAmountPrefill } from "../../../lib/amounts";
import { useFiatAmountInput } from "../../../lib/useFiatAmountInput";
import { type BoundTzOffer, tzOfferFor } from "../../../lib/remit/tzOfferBinding";
import { sendTokenOnBase } from "../../../services/base/BaseTokenTransferService";
import { type ReviewConsent, isReviewConsentExpired } from "../../../services/auth/reviewConsent";
import { usePreparedReview } from "../../../components/send/usePreparedReview";
import { isUserCancelledAuth } from "../../../lib/support/isUserCancelledAuth";
import { EventBus } from "../../../services/events/AppEventBusService";
import { startSendInFlight } from "../../../services/money/announce";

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
import { TZ_METHODS, type ZapRemitDestination } from "../../../lib/remit/zapremitForm";
import {
  createTzOrder,
  quoteTzPayout,
  type TzStablePayment,
  tzPaymentLapsed,
} from "../../../services/remit/RemitService";
import { ownRemitRefundTargets } from "../../../services/remit/remitRefundTargets";
import AppFooter from "../../../components/AppFooter";

type Props = WalletSendStablecoinProps;

const WalletSendStablecoinModal: React.FC<Props> = ({
  visible,
  onClose,
  onBack,
  onPayoutSwap,
  prefilledAddress,
  prefilledAmount,
  presetPayout,
  maxStablecoinAvailable,
  token,
  onSuccess,
  person,
  replacedAddress,
  balanceOptions,
  balance,
  onPickBalance,
  saveContact,
}) => {
  const { amount, setAmount, handleChangeText, parsedAmount, exceedsBalance, isBelowMinimum } =
    useFiatAmountInput({
      maxAmount: maxStablecoinAvailable,
      minAmount: STABLECOIN_MIN_SEND_AMOUNT,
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
  // A Tanzanian bank, Lipa Namba or TanQR paid from this balance: the amount
  // is typed in shillings, the order then states the exact stable amount and
  // the address, and a second press sends exactly that.
  const [payout, setPayout] = useState<ZapRemitDestination | null>(null);
  const [tzsDigits, setTzsDigits] = useState("");
  const [tzEstimate, setTzEstimate] = useState<number | null>(null);
  // The order's offer for the stable it was priced in; another balance paying
  // retires it (a new order is fetched), it is never relabelled.
  const [tzBound, setTzBound] = useState<BoundTzOffer | null>(null);
  // Synchronous in-flight latch for the order request (see handleTzOrder).
  const tzOrderInFlight = useRef(false);
  const stableCode = token?.code === "USD" ? "USDC" : "EURC";
  const tzsAmount = Number(tzsDigits) || 0;
  const tzPayment = tzOfferFor(tzBound, stableCode);
  const tzMethod = payout ? TZ_METHODS.find((m) => m.code === payout.methodCode) : undefined;
  const tzOutOfBand =
    !!tzMethod && tzsAmount > 0 && (tzsAmount < tzMethod.min || tzsAmount > tzMethod.max);
  const tzStableAmount = tzPayment ? Number(tzPayment.amount) : tzEstimate;
  const tzOverBalance =
    tzStableAmount != null &&
    maxStablecoinAvailable != null &&
    tzStableAmount > maxStablecoinAvailable;
  // Every send reaches this screen with its recipient decided (the recipient
  // sheet, a scan, a contact, Send again) or as a card top-up.
  const recipient = (prefilledAddress ?? "").trim();
  // A short screen compacts the keypad before it scrolls.
  const keypadFit = useKeypadFit();
  // Exact scanned amount (full token precision). The input DISPLAYS at most
  // 2 decimals, but this exact string is what gets sent — display-capped,
  // never rounded or truncated in the background. Cleared the moment the
  // user edits the field: a manual entry is its own intent.
  const [exactScannedAmount, setExactScannedAmount] = useState<string | null>(null);
  const amountEditable = !isRequesting;
  // The scan keeps full precision, so it can top the balance by less than the
  // 2-decimal display shows (scanned 1.004, held 1.00). Checked on the exact
  // string so the CTA blocks there too.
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
    // A scanned TanQR opens straight on the shilling amount for that merchant.
    setPayout(presetPayout ?? null);
    setTzsDigits("");
    setTzEstimate(null);
    setTzBound(null);
    // A scanned amount is always kept, even above the balance (#1486): the
    // field shows what the QR asked for and the CTA stays blocked with the
    // "exceeds balance" hint, instead of silently emptying the field.
    const prefill = scannedAmountPrefill(prefilledAmount);
    setExactScannedAmount(prefill.exact);
    setAmount(prefill.display);
    // No balance dependency: the prefill no longer depends on it, and a balance
    // refresh must not reset the recipient or an amount the user edited.
  }, [visible, prefilledAmount, presetPayout, setAmount]);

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

  // The shown price for the typed shillings; the order states the real one.
  useEffect(() => {
    if (!payout || tzsAmount <= 0 || tzOutOfBand) {
      setTzEstimate(null);
      return;
    }
    let live = true;
    const handle = setTimeout(() => {
      quoteTzPayout(tzsAmount)
        .then((p) => live && setTzEstimate(stableCode === "USDC" ? p.usdc : p.eurc))
        .catch(() => live && setTzEstimate(null));
    }, 400);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [payout, tzsAmount, tzOutOfBand, stableCode]);

  // Any edit to the shillings drops an order already priced for the old amount.
  const editTzs = (next: string) => {
    if (isRequesting) return;
    setTzBound(null);
    setSendFailed(false);
    setTzsDigits(next.replace(/^0+/, "").slice(0, 9));
  };

  // First press: the order, which states the exact amount and address. Nothing
  // moves; an unpaid order lapses on its own.
  const handleTzOrder = async () => {
    if (!payout || tzsAmount <= 0 || tzOutOfBand || isRequesting) return;
    // Two taps can land before React commits isRequesting, and both closures
    // would still read false; the ref is the latch that makes it one order.
    if (tzOrderInFlight.current) return;
    tzOrderInFlight.current = true;
    // A lapsed offer this replaces is dropped first, so a failed request
    // (#2026: no answer, outcome unknown) never leaves its stale amount shown.
    // The order is not retried on its own; Try again is the user's next tap.
    setTzBound(null);
    setIsRequesting(true);
    setSendFailed(false);
    try {
      // The user pays this order from their own address, which the service
      // refunds by itself; only a Lightning target is named here.
      const { lightningAddress } = await ownRemitRefundTargets();
      const order = await createTzOrder(tzsAmount, payout.recipient, { lightningAddress });
      const offer = stableCode === "USDC" ? order.usdc : order.eurc;
      // A Tanzanian bank takes USDC only: from Euro, that exact USDC is bought
      // on the way and settles at the order's own address.
      if (!offer && stableCode === "EURC" && order.usdc && onPayoutSwap) {
        onPayoutSwap({ payTo: order.usdc.payTo, amount: order.usdc.amount, label: payout.summary });
        return;
      }
      if (!offer) throw new Error(`no ${stableCode} offer`);
      setTzBound({ stable: stableCode, offer });
    } catch (err) {
      setSendFailed(true);
      void reportErrorToSupport({
        error: err,
        userMessage: "I tried to start a payout to Tanzania and it did not start.",
      }).catch(() => {});
    } finally {
      tzOrderInFlight.current = false;
      setIsRequesting(false);
    }
  };

  // A manual keypad edit is its own intent — it drops the exact scan string.
  const handleDigit = (digit: string) => {
    if (payout) return editTzs(tzsDigits + digit);
    if (!amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(amount + digit);
  };
  const handleDecimal = () => {
    if (payout || !amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(`${amount}.`);
  };
  const handleDelete = () => {
    if (payout) return editTzs(tzsDigits.slice(0, -1));
    if (!amountEditable) return;
    setExactScannedAmount(null);
    handleChangeText(amount.slice(0, -1));
  };

  // `prepared`: the review runs this while it is read (see usePreparedReview):
  // the transfer is built and waits at its broadcast for the review's tap.
  const handleSend = async (exact?: TzStablePayment, prepared?: ReviewConsent) => {
    // The "Save as contact" attempt this send is confirmed with.
    const saveToken = saveContact?.token;
    const addr = (exact?.payTo ?? recipient).trim();
    if (exact) {
      if (tzOverBalance) return;
    } else if (!addr) {
      console.log("[WalletSendStablecoinModal] Address missing");
      return;
    }
    if (!exact && !validAddress) {
      console.log("[WalletSendStablecoinModal] Invalid recipient address");
      return;
    }
    if (!exact && parsedAmount <= 0) {
      console.log("[WalletSendStablecoinModal] Invalid amount");
      return;
    }
    if (!exact && isBelowMinimum) {
      console.log("[WalletSendStablecoinModal] Amount below minimum");
      return;
    }
    if (!exact && scannedExceedsBalance) {
      console.log("[WalletSendStablecoinModal] Exact scanned amount exceeds balance");
      return;
    }
    if (!exact && exceedsBalance) {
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
      // The exact scan string (full precision) wins over the displayed,
      // 2-decimal-capped field; manual input is used as typed. parseUnits gets
      // the string untouched (trailing dot stripped).
      // A payout order names its own amount, which must arrive exactly.
      const sendAmount = exact?.amount ?? (exactScannedAmount ?? amount).replace(/\.$/, "");
      const sentAmount = exact ? Number(exact.amount) : parsedAmount;
      const { hash: txHash, confirmed } = await sendTokenOnBase({
        toAddress: addr as `0x${string}`,
        amount: sendAmount,
        tokenAddress: token?.address ?? BASE_EURC.address,
        tokenDecimals: token?.decimals ?? BASE_EURC.decimals,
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
        } catch {}
      }

      // Paid a Nuri user by username: they join the address book (#1770).
      const paidUsername = !exact ? person?.nuriUsername : undefined;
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

  const isCtaDisabled = payout
    ? isRequesting || tzsAmount <= 0 || tzOutOfBand || tzOverBalance
    : isRequesting || !validAddress || parsedAmount <= 0 || overBalance || isBelowMinimum;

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
  const recipientPerson =
    person ??
    (savedRecipient
      ? { name: savedRecipient.label, nuriUsername: savedRecipient.nuriUsername }
      : null);
  // #1897: the username paid at another address than the one scanned or saved
  // for it. Compared here against the address actually paid, so the note holds
  // whatever picked it. Neutral: a user's Safe and EOA are both theirs.
  const replacedNote = paidAddressNote(replacedAddress, recipient);
  const sendToHeader = sendHeader({
    person: payout ? null : recipientPerson,
    identifier: payout ? payout.summary : recipient || null,
  });
  // A send to someone is reviewed on a sheet first; a payout abroad keeps its
  // own quote step. The token arrives whole (the gas is dripped to the wallet, not taken from
  // the amount), so the review says "No fee".
  const reviewable = !payout && !sendFailed;
  const review: ReviewInput = {
    to: {
      kind: "person",
      name: sendToHeader.name,
      detail: sendToHeader.detail,
      // The address itself, unless a handle names it.
      address: sendToHeader.detail?.startsWith("@") ? null : recipient || null,
    },
    send: { text: `${currencyGlyph} ${exactScannedAmount ?? parsedAmount.toFixed(2)}` },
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
  // What blocks the amount (balance, the payout's band) is the button's label.
  const tzBlock = !payout
    ? null
    : tzOverBalance
      ? t("screen.WalletSendStablecoinModal.exceedsBalanceHint")
      : tzOutOfBand && tzMethod && tzsAmount > 0
        ? tzsAmount < tzMethod.min
          ? t("screen.BitcoinSendScreen.remitMinimum", {
              amount: groupCount(tzMethod.min),
              currency: "TZS",
            })
          : t("screen.BitcoinSendScreen.remitMaximum", {
              amount: groupCount(tzMethod.max),
              currency: "TZS",
            })
        : null;
  // Under the chip: what the shillings cost, the one figure the screen adds.
  const tzHint =
    payout && !tzBlock && tzStableAmount != null
      ? `${tzPayment ? "" : "\u2248 "}${tzStableAmount.toFixed(2)} ${stableCode}`
      : null;
  const amountHint =
    !overBalance && recipient.length > 0 && !validAddress
      ? t("screen.WalletSendStablecoinModal.invalidAddressError")
      : null;

  // A failed attempt only relabels the CTA: still the same button, still the
  // same tap, so retrying costs the user nothing to figure out.
  const ctaLabel = payout
    ? isRequesting
      ? t("screen.WalletSendStablecoinModal.loadingLabel")
      : tzBlock
        ? tzBlock
        : sendFailed
          ? t("screen.WalletSendStablecoinModal.tryAgainLabel")
          : tzPayment
            ? t("screen.BitcoinSendScreen.remitConfirmTo", { name: payout.summary })
            : t("component.PayoutAbroadSheet.continue")
    : isRequesting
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
    subject: `${recipient.trim()}|${amount}|${token?.code ?? "EUR"}`,
    start: (consent) => handleSendRef.current(undefined, consent),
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
            {!payout && recipientPerson && replacedNote ? (
              <Text size="sm" muted align="center">
                {t("screen.WalletSendStablecoinModal.addressReplaced", replacedNote)}
              </Text>
            ) : null}

            {
              // The figure and which balance pays (operation.html 1), in
              // shillings for a payout abroad.
              <SendAmountHero
                onSpare={keypadFit.onSpare}
                figure={
                  payout
                    ? `TZS ${tzsDigits ? groupCount(Number(tzsDigits)) : "0"}`
                    : `${currencyGlyph} ${amount || "0.00"}`
                }
                figureA11y={payout ? `${tzsDigits || "0"} TZS` : `${amount || "0"} ${stableCode}`}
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
                  (payout ? tzHint : amountHint)
                    ? { text: (payout ? tzHint : amountHint) as string, tone: "info" }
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
              if (payout) {
                // A lapsed order is never paid: a fresh one is fetched and its
                // amount shown again before anything moves.
                if (tzPayment && !tzPaymentLapsed(tzPayment.expiresAt)) void handleSend(tzPayment);
                else void handleTzOrder();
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
