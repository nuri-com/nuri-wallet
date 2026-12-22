// @screen wirex.uk-payout-amount
// How many pounds go to a saved UK bank account: the one send amount screen
// (operation.html boards 1 and 2). The account holds euros or dollars, so
// Wirex converts: Review asks for its price, the review sheet states what
// leaves the account and the pounds that arrive, and its Send signs that
// exact price.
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
  payoutReview,
  samePayoutDebit,
} from "../../../lib/wirex/payoutReview";
import { formatSortCodeInput } from "../../../lib/wirex/ukPayments";
import { applyWirexPayoutDebit } from "../../../services/wirex/payoutOptimisticDebit";
import { startSepaInFlight } from "../../../services/money/announce";
import { emitTransactionsRefresh } from "../../../services/money/historyRefresh";
import { startMovePill } from "../../../services/wallet/CardTransferPill";
import { UK_TRANSFER_UNCONFIRMED_CODE } from "../../../lib/wirex/ukPendingTransfer";
import {
  WirexApiError,
  WirexUkTransferUnconfirmedError,
  wirexService,
  type WirexUkPayee,
  type WirexUkTransferQuote,
} from "../../../services/wirex/WirexService";

// The unconfirmed earlier payment holds this one (a quote refused for it holds
// too): said on the screen, and nothing is quoted or signed.
function isUnconfirmedHold(error: unknown): boolean {
  const code = error instanceof WirexApiError ? error.code : "";
  return (
    error instanceof WirexUkTransferUnconfirmedError ||
    code.startsWith(UK_TRANSFER_UNCONFIRMED_CODE)
  );
}

type Props = {
  visible: boolean;
  onClose: () => void;
  wallet: string;
  payee: WirexUkPayee | null;
  /** The account's own currency: its balance pays first. */
  currency: PayoutCurrency;
  onSuccess: () => void;
};

/** A price the review states: the quote, the token that pays it, when it was asked. */
type Priced = {
  quote: WirexUkTransferQuote;
  token: PayoutDebitToken;
  debit: { amount: number; currency: string };
  at: number;
};

const UkPayoutAmountModal: React.FC<Props> = ({
  visible,
  onClose,
  wallet,
  payee,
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
  // An earlier UK payment may have gone and is not settled yet: nothing new is
  // quoted or signed until it is. null while that is being checked.
  const [held, setHeld] = useState<boolean | null>(null);

  useEffect(() => {
    opening.current += 1;
    if (!visible) return;
    setAmount("");
    setSendError(null);
    setSubmitting(false);
    setPricing(false);
    setPriced(null);
    setTokens(null);
    setHeld(null);
    let cancelled = false;
    wirexService
      .ukSendHeld()
      .then((value) => {
        if (!cancelled) setHeld(value);
      })
      .catch(() => {
        if (!cancelled) setHeld(true);
      });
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
  const block =
    tokens != null && tokens.length === 0
      ? t("screen.SepaAmountConfirmationModal.noTokenHint")
      : null;

  const edit = (next: string) => {
    if (submitting || pricing) return;
    setSendError(null);
    setPriced(null);
    setAmount(clampCentsInput(next));
  };

  // Review. No balance is held in pounds, so every token is judged by its
  // quote (the fee-inclusive debit in that token), never against the pounds;
  // a quote that does not say what leaves the balance is never signed.
  const price = useCallback(async () => {
    if (!payee || !tokens?.length || !(value > 0) || held !== false) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setPricing(true);
    try {
      let found: Priced | null = null;
      for (const token of tokens) {
        const estimate = await wirexService.ukTransferEstimate({
          payeeId: payee.payeeId,
          amount: typed,
          tokenAddress: token.tokenAddress,
        });
        if (!current()) return;
        if (estimate.debitAmount != null && estimate.debitAmount <= token.balance) {
          found = {
            quote: estimate,
            token,
            debit: { amount: estimate.debitAmount, currency: token.tokenSymbol },
            at: Date.now(),
          };
          break;
        }
      }
      if (!found) {
        setSendError(t("screen.UkPayment.feeHint"));
        return;
      }
      setPriced(found);
    } catch (error) {
      console.warn("[UkPayoutAmountModal] price failed");
      if (!current()) return;
      if (isUnconfirmedHold(error)) setHeld(true);
      setSendError(
        t(
          isUnconfirmedHold(error)
            ? "screen.UkPayment.unconfirmedHint"
            : "screen.UkPayment.sendFailedHint",
        ),
      );
    } finally {
      if (current()) setPricing(false);
    }
  }, [payee, tokens, value, held, typed]);

  // The review's Send: signs the price the review states. One that has run
  // out is asked again first; a changed figure is shown, never signed unseen.
  const send = useCallback(async () => {
    if (!payee || !priced || submitting) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setSubmitting(true);
    try {
      let quote = priced.quote;
      if (Date.now() - priced.at > PAYOUT_PRICE_FRESH_MS) {
        const fresh = await wirexService.ukTransferEstimate({
          payeeId: payee.payeeId,
          amount: typed,
          tokenAddress: priced.token.tokenAddress,
        });
        if (!current()) return;
        const freshDebit =
          fresh.debitAmount != null
            ? { amount: fresh.debitAmount, currency: priced.token.tokenSymbol }
            : null;
        if (!freshDebit || freshDebit.amount > priced.token.balance) {
          setPriced(null);
          setSendError(t("screen.UkPayment.feeHint"));
          return;
        }
        if (!samePayoutDebit(priced.debit, freshDebit)) {
          setPriced({ ...priced, quote: fresh, debit: freshDebit, at: Date.now() });
          return;
        }
        quote = fresh;
      }
      // Off while it is sent: only an unconfirmed send keeps it off after.
      setHeld(true);
      const transfer = await wirexService.ukTransfer(quote);
      // Followed like a bank send: the bank feed lists the transfer by id,
      // and the balance it left is the debit token's.
      if (quote.debitAmount != null) {
        void startSepaInFlight({
          transferId: transfer.transferId,
          amount: quote.debitAmount,
          fiat: isPayoutCurrencyToken(priced.token, "USD") ? "USD" : "EUR",
        }).catch(() => {});
        // Off the card balance now, fee included; a failed transfer gives it back.
        void applyWirexPayoutDebit({
          transferId: transfer.transferId,
          amount: quote.debitAmount,
          token: priced.token,
        }).catch(() => {});
      }
      startMovePill().settleByRows(transfer.transferId);
      // The history reads the bank again (#2192), even when the sheet moved on.
      emitTransactionsRefresh();
      if (current()) onSuccess();
    } catch (error) {
      // Back on the amount, saying so. Never log account or amount details.
      console.warn("[UkPayoutAmountModal] send failed");
      if (!current()) return;
      setPriced(null);
      // ukTransfer throws anything but WirexUkTransferUnconfirmedError only when
      // nothing went.
      if (isUnconfirmedHold(error)) {
        setHeld(true);
        setSendError(t("screen.UkPayment.unconfirmedHint"));
      } else {
        setHeld(false);
        setSendError(t("screen.UkPayment.sendFailedHint"));
      }
    } finally {
      if (current()) setSubmitting(false);
    }
  }, [payee, priced, submitting, typed, onSuccess]);

  const payeeRow = payee
    ? t("screen.UkPayment.payeeRow", {
        sortCode: formatSortCodeInput(payee.sortCode),
        last4: payee.accountNumber.slice(-4),
      })
    : null;
  const message = held === true && !sendError ? t("screen.UkPayment.unconfirmedHint") : sendError;
  // What pays: the account's own currency first, as the quote tries it.

  return (
    <PayoutAmountScreen
      visible={visible}
      onClose={onClose}
      header={{ title: "send-to", name: payee?.name || null, detail: payeeRow }}
      figure={`\u00a3 ${amount || "0.00"}`}
      figureA11y={`${amount || "0"} GBP`}
      from={{
        label: t("screen.MoveSheet.from"),
        value: t("screen.HomeScreen.bankAndCard"),
        image: VISA_LOGO,
      }}
      message={message ? { text: message, tone: sendError ? "alert" : "info" } : null}
      onDigit={(d) => edit(amount + d)}
      onDecimal={() => edit(`${amount || "0"}.`)}
      onDelete={() => edit(amount.slice(0, -1))}
      block={block}
      disabled={held !== false || !payee || !tokens?.length || !(value > 0)}
      pricing={pricing}
      onReview={() => void price()}
      review={
        priced
          ? payoutReview({
              name: payee?.name || null,
              detail: payeeRow,
              amount: value,
              currency: "GBP",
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

export default UkPayoutAmountModal;
