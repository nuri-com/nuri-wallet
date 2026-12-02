// @screen receive.amount
// "Add an amount" on the receive screen (home-receive-add.html, "Lightning ·
// with an amount"): the one amount layout of the app (operation.html boards 1,
// 11): the figure centred with its glyph, the other unit under it as the ⇅
// switch, the keypad, Done. It only returns the amount; the receive screen
// turns it into an invoice (Lightning) or an amount on the address (onchain).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, ButtonText, IconButton, Scroll, View } from "@ds";

import AmountKeypad from "../AmountKeypad";
import AppFooter from "../AppFooter";
import { SATS_UNIT, bitcoinSecondaryAmount } from "../AmountDisplay";
import DsSheetHost from "../DsSheetHost";
import SendAmountHero from "../send/SendAmountHero";
import SendToTopbar from "../send/SendToTopbar";
import { satsFromAmountEntry } from "../../lib/bitcoin/convert";
import { useLiveBtcPrice } from "../../lib/bitcoin/useLiveBtcPrice";
import { useHomeCurrency } from "../../lib/currency/useHomeCurrency";
import { groupCount } from "../../lib/formatting";
import { t } from "../../lib/i18n";
import { sanitizeDigits, sanitizeFiatDigits } from "../../lib/sanitizeDigits";
import { useCurrencyToggle, useKeypadEntry } from "../../lib/useCurrencyToggle";
import { useKeypadFit } from "../../lib/useKeypadFit";
import { btcSpotPriceService } from "../../services/pricing/BtcSpotPriceService";

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Why an amount cannot be received (Lightning's limits); null when it can. */
  problem: (sats: number) => string | null;
  onDone: (sats: number) => void;
};

export default function ReceiveAmountSheet({ visible, onClose, problem, onDone }: Props) {
  type InputMode = "sats" | "fiat";
  const fiatSymbol = useHomeCurrency();
  const [fiatPerBtc, setFiatPerBtc] = useState<number | null>(null);
  const keypadFit = useKeypadFit();
  const {
    digitsA: satsDigits,
    digitsB: fiatDigits,
    setDigitsA: setSatsDigits,
    setDigitsB: setFiatDigits,
    toggle,
    isModeA: isSatsMode,
  } = useCurrencyToggle({
    modeA: "sats" as InputMode,
    modeB: "fiat" as InputMode,
    initialMode: "sats",
    initialDigitsA: "",
    initialDigitsB: "",
    visible,
  });

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    void btcSpotPriceService
      .getFresh(fiatSymbol)
      .then((snapshot) => {
        if (mounted && snapshot.valid && snapshot.price !== null && snapshot.price > 0) {
          setFiatPerBtc(snapshot.price);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [visible, fiatSymbol]);
  useLiveBtcPrice(visible, fiatSymbol, satsDigits, fiatDigits, setFiatPerBtc);

  const onSats = useCallback(
    (text: string) => setSatsDigits(sanitizeDigits(text)),
    [setSatsDigits],
  );
  const onFiat = useCallback(
    (text: string) => setFiatDigits(sanitizeFiatDigits(text)),
    [setFiatDigits],
  );
  const { handleDigit, handleDecimal, handleDelete } = useKeypadEntry({
    isModeA: isSatsMode,
    digitsA: satsDigits,
    digitsB: fiatDigits,
    onChangeA: onSats,
    onChangeB: onFiat,
  });

  const sats = useMemo(() => {
    const value = satsFromAmountEntry(isSatsMode, satsDigits, fiatDigits, fiatPerBtc);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  }, [isSatsMode, satsDigits, fiatDigits, fiatPerBtc]);
  const primaryAmount = isSatsMode ? groupCount(sats) : fiatDigits || "0";
  const secondaryAmount = bitcoinSecondaryAmount(isSatsMode, sats, fiatPerBtc);
  const fiatGlyph = fiatSymbol === "USD" ? "$" : "\u20ac";
  const primaryGlyph = isSatsMode ? "\u20bf" : fiatGlyph;
  const secondaryGlyph = isSatsMode ? fiatGlyph : "\u20bf";
  const blocked = sats > 0 ? problem(sats) : null;

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <SendToTopbar
        header={{ title: "send-to", name: null, detail: null }}
        titleText={t("screen.Receive.addAmount")}
        trailing={
          <IconButton
            icon="cross"
            variant="soft"
            accessibilityLabel={t("common.close")}
            onPress={onClose}
          />
        }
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
          <SendAmountHero
            onSpare={keypadFit.onSpare}
            figure={`${primaryGlyph} ${primaryAmount}`}
            figureA11y={`${primaryAmount} ${isSatsMode ? SATS_UNIT : fiatSymbol}`}
            toggle={{
              label: `${secondaryGlyph} ${secondaryAmount}`,
              a11y: `${secondaryAmount} ${isSatsMode ? fiatSymbol : SATS_UNIT}, ${t("common.swapCurrency")}`,
              onPress: toggle,
            }}
            from={null}
            message={blocked ? { text: blocked, tone: "alert" } : null}
          />
          <AmountKeypad
            compact={keypadFit.compact}
            onLayout={keypadFit.onKeypadLayout}
            onDigit={handleDigit}
            onDecimal={isSatsMode ? undefined : handleDecimal}
            onDelete={handleDelete}
          />
        </View>
      </Scroll>
      <AppFooter>
        <Button
          size="lg"
          variant="solid"
          accent="lilac"
          disabled={sats <= 0 || blocked !== null}
          onPress={() => onDone(sats)}
        >
          <ButtonText>{t("screen.Receive.done")}</ButtonText>
        </Button>
      </AppFooter>
    </DsSheetHost>
  );
}
