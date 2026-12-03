// @screen receive.bitcoin
// "From a bitcoin wallet" (home-receive-add.html, Receive "name + select"):
// one switch for what the payer sends (Lightning or Onchain), the QR, then
// where it lands, an optional amount and the address with its copy button,
// Share at the bottom. Lightning lands in the Lightning balance; onchain picks
// the Lightning balance (today's "Instant" address, joined after the unlock) or,
// with an onchain wallet, the onchain balance. An amount turns the Lightning
// address into an invoice that expires, and rides an onchain QR as a bitcoin
// link. Once that invoice is paid, the QR gives way to a lasting receipt
// (Payment arrived, then Paid) with New request (#2044, ported from the old
// invoice sheet). The payment link's "Receive as" and any conversion on
// arrival are not here: they do not work today.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Share } from "react-native";
import { Button, ButtonText, NuriIcon, Scroll, Text, View } from "@ds";

import AppFooter from "../AppFooter";
import DsSheetHost from "../DsSheetHost";
import MenuSheet from "../MenuSheet";
import ReceiveAmountSheet from "./ReceiveAmountSheet";
import { BackTop, DetailRow, InfoCard, QrSquare, Rows, Segmented } from "./ReceiveParts";
import { copyToClipboard } from "../../lib/copyToClipboard";
import { groupCount } from "../../lib/formatting";
import { BTC_LOGO, LIGHTNING_LOGO } from "../../lib/railMarks";
import { t } from "../../lib/i18n";
import {
  type ReceiveLanding,
  type ReceiveTab,
  receiveTarget,
} from "../../lib/receive/receiveTarget";
import { shortIdentifier } from "../../lib/send/sendHeader";
import { ARKADE_LIGHTNING_RECEIVE_ROWS_EVENT } from "../../services/arkade/internal/receiveUpdatedEvents";
import {
  type InvoiceReceiptPhase,
  type InvoiceReceiptRow,
  type InvoiceReceiptTarget,
  receiptEnded,
  receiptPhaseFromRows,
} from "../../services/arkade/invoiceReceipt";
import { EventBus } from "../../services/events/AppEventBusService";

const K = "screen.Receive";

type Props = {
  visible: boolean;
  /** Back to the menu it was opened from (Receive or Add money). */
  onBack: () => void;
  onClose: () => void;
  lightningAddress: string | null;
  /** The Lightning balance's onchain address (today's "Instant"). */
  instantAddress: string | null;
  /** The onchain balance's address; null without an onchain wallet. */
  onchainAddress: string | null;
  isGenerating: boolean;
  /** The Lightning balance's address could not be made: say so and retry. */
  addressFailed: boolean;
  onRetry: () => void;
  createInvoice: (sats: number) => Promise<{
    invoice: string;
    expiresAtMs: number;
    /** The server's swap id; without it the screen cannot tell this invoice got paid. */
    swapId?: string;
    paymentHash?: string;
  }>;
  /** Why Lightning cannot receive this amount (the swap service's limits). */
  lightningProblem: (sats: number) => string | null;
};

type Invoice = {
  sats: number;
  value: string;
  expiresAtMs: number;
  /** What a receipt must match (invoiceReceipt.ts). */
  swapId: string;
  paymentHash?: string;
};

/** "9:54": what an invoice has left. */
function clock(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function ReceiveBitcoinSheet({
  visible,
  onBack,
  onClose,
  lightningAddress,
  instantAddress,
  onchainAddress,
  isGenerating,
  addressFailed,
  onRetry,
  createInvoice,
  lightningProblem,
}: Props) {
  const [tab, setTab] = useState<ReceiveTab>("lightning");
  const [landing, setLanding] = useState<ReceiveLanding>("lightning");
  const [amountSats, setAmountSats] = useState<number | null>(null);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [invoiceState, setInvoiceState] = useState<"idle" | "creating" | "failed">("idle");
  const [amountOpen, setAmountOpen] = useState(false);
  const [landingOpen, setLandingOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // What is known about the shown invoice's payment, keyed to its swap: a new
  // invoice starts from "waiting", and an update for an earlier one cannot
  // land on the next (#2044).
  const [receipt, setReceipt] = useState<{ swapId: string; phase: InvoiceReceiptPhase } | null>(
    null,
  );
  // Each request is numbered: an invoice that answers after the amount changed,
  // or after the screen closed, is dropped.
  const requestRef = useRef(0);

  // Every opening starts on Lightning with no amount, as the address screen.
  useEffect(() => {
    requestRef.current += 1;
    if (!visible) return;
    setTab("lightning");
    setLanding("lightning");
    setAmountSats(null);
    setInvoice(null);
    setInvoiceState("idle");
    setCopied(false);
    setReceipt(null);
  }, [visible]);

  // No onchain wallet: onchain always lands in the Lightning balance.
  useEffect(() => {
    if (!onchainAddress) setLanding("lightning");
  }, [onchainAddress]);

  const makeInvoice = useCallback(
    (sats: number) => {
      const mine = ++requestRef.current;
      setInvoice(null);
      setInvoiceState("creating");
      createInvoice(sats)
        .then((made) => {
          if (requestRef.current !== mine) return;
          const value = String(made?.invoice ?? "").trim();
          if (!value) throw new Error("empty invoice");
          const expiresAtMs =
            made.expiresAtMs > Date.now() ? made.expiresAtMs : Date.now() + 10 * 60 * 1000;
          setReceipt(null);
          setInvoice({
            sats,
            value,
            expiresAtMs,
            swapId: String(made?.swapId ?? "").trim(),
            paymentHash: String(made?.paymentHash ?? "").trim() || undefined,
          });
          setInvoiceState("idle");
        })
        .catch(() => {
          if (requestRef.current === mine) setInvoiceState("failed");
        });
    },
    [createInvoice],
  );

  // Lightning with an amount needs its invoice: made when the amount is set or
  // the Lightning side is shown again for an amount that has none yet.
  useEffect(() => {
    if (!visible || tab !== "lightning" || !amountSats) return;
    if (invoice?.sats === amountSats || invoiceState !== "idle") return;
    makeInvoice(amountSats);
  }, [visible, tab, amountSats, invoice, invoiceState, makeInvoice]);

  const receiptTarget = useMemo<InvoiceReceiptTarget | null>(
    () =>
      invoice?.swapId
        ? {
            swapId: invoice.swapId,
            paymentHash: invoice.paymentHash,
            invoice: invoice.value,
            amountSats: invoice.sats,
          }
        : null,
    [invoice],
  );

  // Follows the receive sync rows for the shown invoice; they only move the
  // receipt forward (invoiceReceipt.ts).
  useEffect(() => {
    if (!visible || !receiptTarget) return;
    const target = receiptTarget;
    return EventBus.on<{ rows?: InvoiceReceiptRow[] }>(
      ARKADE_LIGHTNING_RECEIVE_ROWS_EVENT,
      (payload) => {
        const rows = Array.isArray(payload?.rows) ? payload.rows : [];
        setReceipt((current) => {
          const phase = current?.swapId === target.swapId ? current.phase : "waiting";
          const advanced = receiptPhaseFromRows(phase, rows, target);
          return current?.swapId === target.swapId && advanced === phase
            ? current
            : { swapId: target.swapId, phase: advanced };
        });
      },
    );
  }, [visible, receiptTarget]);

  const receiptPhase: InvoiceReceiptPhase =
    receiptTarget && receipt?.swapId === receiptTarget.swapId ? receipt.phase : "waiting";
  const paid =
    tab === "lightning" &&
    !!invoice &&
    invoice.sats === amountSats &&
    (receiptPhase === "detected" || receiptPhase === "received");

  // A request starts over: no amount, the address again.
  const newRequest = () => {
    requestRef.current += 1;
    setInvoice(null);
    setInvoiceState("idle");
    setAmountSats(null);
    setReceipt(null);
  };

  // An invoice the server refused or let expire is gone, as a lapsed one is.
  useEffect(() => {
    if (receiptEnded(receiptPhase)) newRequest();
    // biome-ignore lint/correctness/useExhaustiveDependencies: newRequest only resets state
  }, [receiptPhase]);

  // The invoice's clock; a lapsed one is gone, and the screen is back on the
  // address with no amount, as nothing can pay it any more. A paid invoice
  // keeps its receipt whatever the clock says.
  useEffect(() => {
    if (!invoice || paid) return;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      if (at >= invoice.expiresAtMs) {
        setInvoice(null);
        setAmountSats(null);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [invoice, paid]);

  const target = receiveTarget({
    tab,
    landing,
    amountSats,
    lightningAddress,
    invoice: invoice?.sats === amountSats ? (invoice?.value ?? null) : null,
    instantAddress,
    onchainAddress,
  });
  const secondsLeft = invoice ? Math.floor((invoice.expiresAtMs - now) / 1000) : 0;
  const showClock = tab === "lightning" && !!invoice && invoice.sats === amountSats && !paid;

  const copy = async () => {
    if (!target) return;
    if (await copyToClipboard(target.value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  // What stands where the QR would be while there is none.
  const placeholder = (() => {
    if (target) return null;
    if (tab === "lightning") {
      if (amountSats) {
        return invoiceState === "failed"
          ? { text: t("screen.LightningInvoiceSheet.error"), retry: () => makeInvoice(amountSats) }
          : { text: t("screen.LightningInvoiceSheet.creating"), retry: null };
      }
      // No username, no Lightning address: an amount makes an invoice.
      return { text: t(`${K}.lightningNeedsAmount`), retry: null };
    }
    if (isGenerating) return { text: t("screen.HomeScreen.receiveEmpty"), retry: null };
    return landing === "lightning" && addressFailed
      ? { text: t("screen.BitcoinReceiveModal.walletGettingReady"), retry: onRetry }
      : { text: t("screen.HomeScreen.receiveEmpty"), retry: null };
  })();

  const targetLabel = !target
    ? null
    : target.kind === "invoice"
      ? t(`${K}.lightningInvoice`)
      : target.kind === "lightning-address"
        ? t(`${K}.lightningAddress`)
        : t(`${K}.address`);
  const landingLabel =
    landing === "onchain" ? t(`${K}.onchainBalance`) : t(`${K}.lightningBalance`);
  const canPickLanding = tab === "onchain" && !!onchainAddress;

  return (
    <>
      <DsSheetHost visible={visible} onClose={onClose} mode="full">
        <BackTop
          title={t(`${K}.fromBitcoinWallet`)}
          onBack={onBack}
          trailing={
            showClock ? (
              <View variant="soft" radius="full" paddingX="sm" paddingY="xs">
                <Text size="sm" emphasis>
                  {clock(secondsLeft)}
                </Text>
              </View>
            ) : null
          }
        />
        <Scroll safeAreaBottom={false}>
          <View direction="column" align="stretch" gap="lg" paddingX="lg" paddingBottom="lg">
            <Segmented<ReceiveTab>
              options={[
                { key: "lightning", label: t(`${K}.lightning`) },
                { key: "onchain", label: t(`${K}.onchain`) },
              ]}
              value={tab}
              onChange={setTab}
            />
            <InfoCard>
              {paid ? (
                // The receipt stands where the QR was, until the screen closes
                // or a new request starts.
                <View direction="column" align="center" justify="center" gap="sm" paddingY="xl">
                  <NuriIcon name={receiptPhase === "received" ? "check-circle" : "spinner"} />
                  <Text size="lg" emphasis align="center">
                    {t(
                      receiptPhase === "received"
                        ? "screen.LightningInvoiceSheet.paidTitle"
                        : "screen.LightningInvoiceSheet.detectedTitle",
                    )}
                  </Text>
                  <Text size="md" muted align="center">
                    {t(
                      receiptPhase === "received"
                        ? "screen.LightningInvoiceSheet.paidBody"
                        : "screen.LightningInvoiceSheet.detectedBody",
                    )}
                  </Text>
                </View>
              ) : target ? (
                <QrSquare value={target.qr} mark={tab === "lightning" ? "lightning" : "bitcoin"} />
              ) : (
                <View direction="column" align="center" justify="center" gap="md" paddingY="xl">
                  <Text size="md" muted align="center">
                    {placeholder?.text ?? ""}
                  </Text>
                  {placeholder?.retry ? (
                    <Button size="sm" variant="soft" onPress={placeholder.retry}>
                      <ButtonText>{t("screen.LightningInvoiceSheet.tryAgain")}</ButtonText>
                    </Button>
                  ) : null}
                </View>
              )}
              <Rows>
                {[
                  <DetailRow
                    key="lands"
                    label={t(`${K}.whereItLands`)}
                    value={tab === "lightning" ? t(`${K}.lightningBalance`) : landingLabel}
                    action={
                      canPickLanding
                        ? {
                            icon: "chevron-down",
                            onPress: () => setLandingOpen(true),
                            a11y: t(`${K}.whereItLands`),
                          }
                        : null
                    }
                  />,
                  <DetailRow
                    key="amount"
                    label={t(`${K}.amount`)}
                    value={amountSats ? `${groupCount(amountSats)} sats` : t(`${K}.addAmount`)}
                    // Lightning's range is the swap service's: said once there is an amount.
                    note={tab === "lightning" && amountSats ? t(`${K}.lightningLimitsNote`) : null}
                    action={{
                      icon: "edit",
                      onPress: () => setAmountOpen(true),
                      a11y: t(`${K}.addAmount`),
                    }}
                  />,
                  target && targetLabel && !paid ? (
                    <DetailRow
                      key="target"
                      label={targetLabel}
                      value={
                        target.kind === "lightning-address"
                          ? target.value
                          : shortIdentifier(target.value)
                      }
                      action={{
                        icon: copied ? "check-circle" : "copy",
                        onPress: () => void copy(),
                        a11y: t("common.copy"),
                      }}
                    />
                  ) : null,
                ]}
              </Rows>
            </InfoCard>
          </View>
        </Scroll>
        <AppFooter>
          {paid ? (
            <Button size="lg" variant="solid" accent="neutral" onPress={newRequest}>
              <ButtonText>{t("screen.LightningInvoiceSheet.newRequest")}</ButtonText>
            </Button>
          ) : (
            <Button
              size="lg"
              variant="solid"
              accent="neutral"
              disabled={!target}
              onPress={() => {
                if (target) void Share.share({ message: target.qr }).catch(() => {});
              }}
            >
              <ButtonText>{t("common.share")}</ButtonText>
            </Button>
          )}
        </AppFooter>
      </DsSheetHost>

      <ReceiveAmountSheet
        visible={visible && amountOpen}
        onClose={() => setAmountOpen(false)}
        problem={(sats) => (tab === "lightning" ? lightningProblem(sats) : null)}
        onDone={(sats) => {
          setAmountOpen(false);
          setInvoice(null);
          setInvoiceState("idle");
          setAmountSats(sats);
        }}
      />

      {/* Where an onchain payment lands, as a select (bottom sheet). The rows
          carry the balances' names and the logos the home draws them with. */}
      <MenuSheet<ReceiveLanding>
        visible={visible && landingOpen}
        onClose={() => setLandingOpen(false)}
        title={t(`${K}.whereItLands`)}
        selected={landing}
        items={[
          {
            key: "lightning",
            icon: "lightning",
            image: LIGHTNING_LOGO,
            label: t(`${K}.lightningBalance`),
            sublabel: t(`${K}.lightningBalanceHint`),
          },
          {
            key: "onchain",
            icon: "bitcoin",
            image: BTC_LOGO,
            label: t(`${K}.onchainBalance`),
            sublabel: t(`${K}.onchainBalanceHint`),
          },
        ]}
        onSelect={(key) => {
          setLanding(key);
          setLandingOpen(false);
        }}
      />
    </>
  );
}
