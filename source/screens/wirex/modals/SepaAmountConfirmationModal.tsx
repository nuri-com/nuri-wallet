// @screen wirex.sepa-confirm
// How much goes to a bank account (SEPA): the one send amount screen
// (operation.html boards 1 and 2). Review asks the account for its price, the
// review sheet states what leaves (Wirex debits the amount plus its fee) and
// what arrives, and its Send signs that exact price.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { clampCentsInput } from "../../../lib/amounts";
import PayoutAmountScreen from "../../../components/send/PayoutAmountScreen";
import { t } from "../../../lib/i18n";
import { VISA_LOGO } from "../../../lib/railMarks";
import { pickSepaDebitToken, sepaEstimateDebit } from "../../../lib/wirex/sepa";
import {
  PAYOUT_PRICE_FRESH_MS,
  payoutReview,
  samePayoutDebit,
} from "../../../lib/wirex/payoutReview";
import { startSepaInFlight } from "../../../services/money/announce";
import { emitTransactionsRefresh } from "../../../services/money/historyRefresh";
import { startMovePill } from "../../../services/wallet/CardTransferPill";
import { wirexService } from "../../../services/wirex/WirexService";
import {
  applyWirexPayoutDebit,
  payoutTokenCurrency,
} from "../../../services/wirex/payoutOptimisticDebit";

type DebitToken = { tokenAddress: string; tokenSymbol: string; balance: number };

type Props = {
  visible: boolean;
  onClose: () => void;
  wallet: string;
  accountId: string;
  iban: string;
  bic: string;
  firstName: string;
  lastName: string;
  reference?: string;
  onSuccess: () => void;
};

/** A price the review states: its id, what it debits, when it was asked. */
type Priced = {
  estimationId: string;
  debit: { amount: number; currency: string } | null;
  at: number;
};

const CURRENCY_CODE = "EUR";

// The fee is debit - amount. A euro token debits 1:1, so the largest amount
// that fits is the balance minus that fee; other tokens convert at a rate, so
// only the plain hint applies there.
function feeShortfallHint(balance: number, debit: number, amount: number, symbol: string): string {
  const max = Math.floor((balance - (debit - amount)) * 100) / 100;
  if (!/EUR/i.test(symbol) || !(max > 0)) return t("screen.SepaAmountConfirmationModal.feeHint");
  return t("screen.SepaAmountConfirmationModal.feeHintWithMax", { amount: max.toFixed(2) });
}

const SepaAmountConfirmationModal: React.FC<Props> = ({
  visible,
  onClose,
  wallet,
  accountId,
  iban,
  bic,
  firstName,
  lastName,
  reference,
  onSuccess,
}) => {
  const [amount, setAmount] = useState<string>("");
  // null while the balance is read, undefined once read with nothing to pay.
  const [debitToken, setDebitToken] = useState<DebitToken | null | undefined>(null);
  // Bumped on every open and close: an answer that arrives for an earlier
  // opening never signs, and never closes or speaks for the sheet now open.
  const opening = useRef(0);
  const [pricing, setPricing] = useState(false);
  const [priced, setPriced] = useState<Priced | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Why the last attempt did not go out, under the From line; the screen stays
  // so the user can correct the amount instead of guessing (#1536).
  const [sendError, setSendError] = useState<string | null>(null);

  const recipientName = useMemo(
    () =>
      [firstName, lastName]
        .map((s) => (s || "").trim())
        .filter(Boolean)
        .join(" "),
    [firstName, lastName],
  );

  useEffect(() => {
    opening.current += 1;
    if (!visible) return;
    setAmount("");
    setSendError(null);
    setSubmitting(false);
    setPricing(false);
    setPriced(null);
    setDebitToken(null);
    let cancelled = false;
    wirexService
      .getWallet(wallet)
      .then((result) => {
        if (!cancelled) setDebitToken(pickSepaDebitToken(result.balances) ?? undefined);
      })
      .catch((err) => {
        if (cancelled) return;
        setDebitToken(undefined);
        console.warn("[SepaAmountConfirmationModal] failed to load wallet balances", err);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, wallet]);

  const typed = amount || "0";
  const value = Number(typed);
  const balance = debitToken ? Math.max(0, Number(debitToken.balance)) : null;
  const exceeds = balance != null && Number.isFinite(value) && value > balance;
  const block =
    debitToken === undefined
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

  const cleanIban = iban.replace(/\s+/g, "").toUpperCase();
  const cleanBic = bic.trim().toUpperCase();
  const cleanReference = (reference ?? "").trim();

  // One price for this amount from this token; null when Wirex gave no id.
  const estimate = useCallback(
    async (token: DebitToken): Promise<Priced | null> => {
      const est = await wirexService.sepaEstimate({
        wallet,
        accountId,
        amount: typed,
        iban: cleanIban,
        bic: cleanBic,
        recipientName,
        tokenAddress: token.tokenAddress,
        reference: cleanReference || undefined,
      });
      if (!est.estimationId) return null;
      const debit = sepaEstimateDebit(est.raw, token.tokenAddress);
      return {
        estimationId: est.estimationId,
        debit: debit != null ? { amount: debit, currency: token.tokenSymbol } : null,
        at: Date.now(),
      };
    },
    [wallet, accountId, typed, cleanIban, cleanBic, recipientName, cleanReference],
  );

  // Review: Wirex debits amount + fee from the token. A price that does not
  // fit is refused here, before anything is signed, instead of letting Wirex
  // fail `insufficient_funds`.
  const price = useCallback(async () => {
    if (!debitToken || balance == null || !(value > 0) || block) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setPricing(true);
    try {
      const found = await estimate(debitToken);
      if (!current()) return;
      if (!found) throw new Error("wirex_sepa_estimation_id_missing");
      if (found.debit && found.debit.amount > balance) {
        setSendError(feeShortfallHint(balance, found.debit.amount, value, debitToken.tokenSymbol));
        return;
      }
      setPriced(found);
    } catch {
      // Do NOT log any PII.
      console.warn("[SepaAmountConfirmationModal] price failed");
      if (current()) setSendError(t("screen.SepaAmountConfirmationModal.sendFailedHint"));
    } finally {
      if (current()) setPricing(false);
    }
  }, [debitToken, balance, value, block, estimate]);

  // The review's Send: signs the price the review states. One that has run
  // out is asked again first; a changed figure is shown, never signed unseen.
  const send = useCallback(async () => {
    if (!debitToken || !priced || submitting) return;
    const mine = opening.current;
    const current = () => opening.current === mine;
    setSubmitting(true);
    try {
      let shown = priced;
      if (Date.now() - priced.at > PAYOUT_PRICE_FRESH_MS) {
        const fresh = await estimate(debitToken);
        if (!current()) return;
        if (!fresh) throw new Error("wirex_sepa_estimation_id_missing");
        if (!samePayoutDebit(priced.debit, fresh.debit)) {
          setPriced(fresh);
          return;
        }
        shown = fresh;
      }
      const transfer = await wirexService.sepaTransfer({
        wallet,
        accountId,
        tokenAddress: debitToken.tokenAddress,
        iban: cleanIban,
        bic: cleanBic,
        recipientName,
        amount: typed,
        reference: cleanReference || undefined,
        estimationId: shown.estimationId,
      });
      // A 200 envelope can still carry { ok: false } (provider rejected). Only
      // show completion on a real success, else keep the screen like a throw.
      if (!transfer.ok) throw new Error("wirex_sepa_transfer_rejected");
      if (transfer.transferId) {
        void startSepaInFlight({
          transferId: transfer.transferId,
          amount: value,
          fiat: /usd/i.test(debitToken.tokenSymbol) ? "USD" : "EUR",
        }).catch(() => {});
        // Off the card balance now, fee included; a failed transfer gives it back.
        void applyWirexPayoutDebit({
          transferId: transfer.transferId,
          amount: shown.debit?.amount ?? (payoutTokenCurrency(debitToken) === "EUR" ? value : null),
          token: debitToken,
        }).catch(() => {});
      }
      // The same status pill as every other move: Processing while the bank
      // transfer is pending, then Completed or failed as the bank feed says.
      // Without a transfer id there is nothing to follow, and no pill claims
      // an outcome it cannot know.
      if (transfer.transferId) startMovePill().settleByRows(transfer.transferId);
      // The history reads the bank again (#2192), even when the sheet moved on.
      emitTransactionsRefresh();
      if (current()) onSuccess();
    } catch {
      // Back on the amount, saying why. Closing silently made a rejected
      // transfer look like nothing happened (#1536). Do NOT log any PII.
      console.warn("[SepaAmountConfirmationModal] send failed");
      if (current()) {
        setPriced(null);
        setSendError(t("screen.SepaAmountConfirmationModal.sendFailedHint"));
      }
    } finally {
      if (current()) setSubmitting(false);
    }
  }, [
    debitToken,
    priced,
    submitting,
    estimate,
    wallet,
    accountId,
    cleanIban,
    cleanBic,
    recipientName,
    typed,
    cleanReference,
    value,
    onSuccess,
  ]);

  // Written as the recipient step writes a bank row ("IBAN ···4521").
  const ibanDetail = cleanIban ? `IBAN \u00b7\u00b7\u00b7${cleanIban.slice(-4)}` : null;

  return (
    <PayoutAmountScreen
      visible={visible}
      onClose={onClose}
      header={{ title: "send-to", name: recipientName || null, detail: ibanDetail }}
      figure={`\u20ac ${amount || "0.00"}`}
      figureA11y={`${amount || "0"} ${CURRENCY_CODE}`}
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
      disabled={!debitToken || !(value > 0)}
      pricing={pricing}
      onReview={() => void price()}
      review={
        priced
          ? payoutReview({
              name: recipientName || null,
              detail: ibanDetail,
              amount: value,
              currency: CURRENCY_CODE,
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

export default SepaAmountConfirmationModal;
