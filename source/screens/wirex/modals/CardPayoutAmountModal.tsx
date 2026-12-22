// @screen wirex.card-payout-amount
// How much goes to a saved card: the one send amount screen (operation.html
// boards 1 and 2). Review asks the account for its price, the review sheet
// states what leaves (the fee included) and what the card gets, and the sheet's
// Send signs that exact price.
import React, { useCallback, useEffect, useRef, useState } from "react";

import { clampCentsInput } from "../../../lib/amounts";
import PayoutAmountScreen from "../../../components/send/PayoutAmountScreen";
import { t } from "../../../lib/i18n";
import { VISA_LOGO } from "../../../lib/railMarks";
import {
  isPayoutCurrencyToken,
  payoutDebitCandidates,
  type PayoutCurrency,
  type PayoutDebitToken,
} from "../../../lib/wirex/cardPayout";
import {
  PAYOUT_PRICE_FRESH_MS,
  payoutGlyph,
  payoutReview,
  samePayoutDebit,
} from "../../../lib/wirex/payoutReview";
import { startSepaInFlight } from "../../../services/money/announce";
import { emitTransactionsRefresh } from "../../../services/money/historyRefresh";
import { startMovePill } from "../../../services/wallet/CardTransferPill";
import { applyWirexPayoutDebit } from "../../../services/wirex/payoutOptimisticDebit";
import {
  wirexService,
  type WirexCardTransferQuote,
  type WirexPayoutCard,
} from "../../../services/wirex/WirexService";

type Props = {
  visible: boolean;
  onClose: () => void;
  wallet: string;
  card: WirexPayoutCard | null;
  currency: PayoutCurrency;
  onSuccess: () => void;
};

/** A price the review states: the quote, the token that pays it, when it was asked. */
type Priced = {
  quote: WirexCardTransferQuote;
  token: PayoutDebitToken;
  debit: { amount: number; currency: string } | null;
  at: number;
};

const debitOf = (quote: WirexCardTransferQuote, token: PayoutDebitToken) =>
  quote.debitAmount != null ? { amount: quote.debitAmount, currency: token.tokenSymbol } : null;

const CardPayoutAmountModal: React.FC<Props> = ({
  visible,
  onClose,
  wallet,
  card,
  currency,
  onSuccess,
}) => {
  const [amount, setAmount] = useState("");
  const [tokens, setTokens] = useState<PayoutDebitToken[] | null>(null);
  // Bumped on every open and close: an answer that arrives for an earlier
  // opening never signs, and never closes or speaks for the sheet now open.
  const opening = useRef(0);
  const [pricing, setPricing] = useState(false);
  const [priced, setPriced] = useState<Priced | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    opening.current += 1;
    if (!visible) return;
    setAmount("");
    setSendError(null);
    setSubmitting(false);
    setPricing(false);
    setPriced(null);
    setTokens(null);
    let cancelled = false;
    wirexService
      .getWallet(wallet)
      .then((result) => {
        if (!cancelled) setTokens(payoutDebitCandidates(result.balances, currency));
      })
      .catch(() => {
        if (!cancelled) setTokens([]);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, wallet, currency]);

  const typed = amount || "0";
  const value = Number(typed);
  // The card's own currency is the one the figure states. A same-currency token
  // too small for the amount is out; a token in another currency is judged by
  // its quote (the fee-inclusive debit in that token), never against this figure.
  const own = tokens?.find((x) => isPayoutCurrencyToken(x, currency)) ?? null;
  const payable = (tokens ?? []).filter(
    (x) => !isPayoutCurrencyToken(x, currency) || value <= x.balance,
  );
  const exceeds = tokens != null && tokens.length > 0 && payable.length === 0;
  const block =
    tokens != null && tokens.length === 0
      ? t("screen.SepaAmountConfirmationModal.noTokenHint")
      : exceeds
        ? t("screen.SepaAmountConfirmationModal.insufficientHint")
        : null;

  const edit = (next: string) => {
    if (submitting || pricing) return;
    setSendError(null);
    setPriced(null);
    setAmount(clampCentsInput(next));
  };

  // Review: the first token whose quote fits pays (the debit includes the fee
  // and is stated in that token, so it is compared with that token's balance).
  const price = useCallback(async () => {
    if (!card || !tokens?.length || !(value > 0) || block) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setPricing(true);
    try {
      let found: Priced | null = null;
      // The card-currency token's fee-inclusive debit, kept to name the
      // largest amount that fits when no token covers this one (#1709).
      let ownDebit: number | null = null;
      for (const token of payable) {
        const estimate = await wirexService.cardTransferEstimate({
          recipientId: card.recipientId,
          amount: typed,
          currency,
          tokenAddress: token.tokenAddress,
        });
        if (!current()) return;
        if (token === own && estimate.debitAmount != null) ownDebit = estimate.debitAmount;
        if (estimate.debitAmount == null || estimate.debitAmount <= token.balance) {
          found = { quote: estimate, token, debit: debitOf(estimate, token), at: Date.now() };
          break;
        }
      }
      if (!found) {
        // The fee is debit - amount, in the card's own currency: the most that
        // fits is that token's balance less it.
        const max =
          own && ownDebit != null ? Math.floor((own.balance - (ownDebit - value)) * 100) / 100 : 0;
        setSendError(
          max > 0
            ? t("screen.CardPayout.feeHintWithMax", { amount: max.toFixed(2), currency })
            : t("screen.CardPayout.feeHint"),
        );
        return;
      }
      setPriced(found);
    } catch {
      console.warn("[CardPayoutAmountModal] price failed");
      if (current()) setSendError(t("screen.CardPayout.sendFailedHint"));
    } finally {
      if (current()) setPricing(false);
    }
  }, [card, tokens, value, block, payable, own, typed, currency]);

  // The review's Send: signs the price the review states. One that has run
  // out is asked again first; a changed figure is shown, never signed unseen.
  const send = useCallback(async () => {
    if (!card || !priced || submitting) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setSubmitting(true);
    try {
      let quote = priced.quote;
      if (Date.now() - priced.at > PAYOUT_PRICE_FRESH_MS) {
        const fresh = await wirexService.cardTransferEstimate({
          recipientId: card.recipientId,
          amount: typed,
          currency,
          tokenAddress: priced.token.tokenAddress,
        });
        if (!current()) return;
        const freshDebit = debitOf(fresh, priced.token);
        if (!samePayoutDebit(priced.debit, freshDebit)) {
          setPriced({ ...priced, quote: fresh, debit: freshDebit, at: Date.now() });
          return;
        }
        quote = fresh;
      }
      const transfer = await wirexService.cardTransfer(quote);
      if (!transfer.ok) throw new Error("wirex_card_transfer_rejected");
      // Followed like a bank send: the bank feed lists the card transfer by
      // id. Kept even when the sheet moved on, so the money is still tracked.
      if (transfer.transferId) {
        void startSepaInFlight({
          transferId: transfer.transferId,
          amount: value,
          fiat: currency,
        }).catch(() => {});
        // Off the card balance now, fee included; a failed transfer gives it back.
        void applyWirexPayoutDebit({
          transferId: transfer.transferId,
          amount:
            quote.debitAmount ?? (isPayoutCurrencyToken(priced.token, currency) ? value : null),
          token: priced.token,
        }).catch(() => {});
        startMovePill().settleByRows(transfer.transferId);
      }
      // Accepted without an id: nothing to follow, so no pill ever says
      // "Completed" for it. The history reads the bank again either way (#2192).
      emitTransactionsRefresh();
      if (current()) onSuccess();
    } catch {
      // Back on the amount, saying so. Never log card or amount details.
      console.warn("[CardPayoutAmountModal] send failed");
      if (current()) {
        setPriced(null);
        setSendError(t("screen.CardPayout.sendFailedHint"));
      }
    } finally {
      if (current()) setSubmitting(false);
    }
  }, [card, priced, submitting, typed, currency, value, onSuccess]);

  // What pays: the card's own currency first, as the quote tries it.
  const cardDetail = card ? t("screen.CardPayout.cardRow", { last4: card.last4 }) : null;

  return (
    <PayoutAmountScreen
      visible={visible}
      onClose={onClose}
      header={{ title: "send-to", name: card?.name || null, detail: cardDetail }}
      figure={`${payoutGlyph(currency)} ${amount || "0.00"}`}
      figureA11y={`${amount || "0"} ${currency}`}
      from={{
        label: t("screen.MoveSheet.from"),
        value: t("screen.HomeScreen.bankAndCard"),
        image: VISA_LOGO,
      }}
      message={sendError ? { text: sendError, tone: "alert" } : null}
      onDigit={(d) => edit(amount + d)}
      onDecimal={() => edit(`${amount || "0"}.`)}
      onDelete={() => edit(amount.slice(0, -1))}
      block={block}
      disabled={!card || !tokens?.length || !(value > 0)}
      pricing={pricing}
      onReview={() => void price()}
      review={
        priced
          ? payoutReview({
              name: card?.name || null,
              detail: cardDetail,
              amount: value,
              currency,
              debit: priced.debit,
            })
          : null
      }
      onCloseReview={() => setPriced(null)}
      sending={submitting}
      onSend={() => void send()}
    />
  );
};

export default CardPayoutAmountModal;
