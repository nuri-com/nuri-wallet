// components/send/PayoutAmountScreen.tsx
// The amount screen of a payment the Bank & card account makes (to a bank
// account, a card, a UK account): the same screen as every other send
// (operation.html boards 1, 2 and 6). "Send to" over who is paid, the figure
// with its glyph, "From Bank & card" with what it has available, the keypad,
// and Review, which asks the account for its price first and then opens the
// review sheet stating what leaves and what arrives. Nothing is signed before
// the sheet's Send. The money logic stays with each payment's own screen.
import { useRef } from "react";
import type { ImageSourcePropType } from "react-native";

import { Button, ButtonIcon, ButtonText, IconButton, Scroll, View } from "@ds";

import type { AmountMessage } from "../AmountDisplay";
import AmountKeypad from "../AmountKeypad";
import AppFooter from "../AppFooter";
import DsSheetHost from "../DsSheetHost";
import { t } from "../../lib/i18n";
import type { ReviewInput } from "../../lib/send/reviewRows";
import type { SendHeader } from "../../lib/send/sendHeader";
import { useKeypadFit } from "../../lib/useKeypadFit";
import SendAmountHero from "./SendAmountHero";
import { SendFixedBalance } from "./SendFromRow";
import SendReviewSheet from "./SendReviewSheet";
import SendToTopbar from "./SendToTopbar";

type Props = {
  visible: boolean;
  onClose: () => void;
  header: SendHeader;
  /** "€ 20.00", "£ 12.50". */
  figure: string;
  figureA11y: string;
  /** The paying balance, stated (one account pays these). */
  from: { label: string; value: string; image: ImageSourcePropType };
  message: AmountMessage | null;
  onDigit: (digit: string) => void;
  onDecimal: () => void;
  onDelete: () => void;
  /** What blocks the amount (balance, no funds): the disabled button's label. */
  block: string | null;
  /** Nothing typed yet, or the screen cannot price it. */
  disabled: boolean;
  /** The price is being asked for (the Review tap). */
  pricing: boolean;
  onReview: () => void;
  /** The priced review; shown while set. */
  review: ReviewInput | null;
  onCloseReview: () => void;
  /** Sent and waiting for the account's answer. */
  sending: boolean;
  onSend: () => void;
};

export default function PayoutAmountScreen({
  visible,
  onClose,
  header,
  figure,
  figureA11y,
  from,
  message,
  onDigit,
  onDecimal,
  onDelete,
  block,
  disabled,
  pricing,
  onReview,
  review,
  onCloseReview,
  sending,
  onSend,
}: Props) {
  const keypadFit = useKeypadFit();
  // The sheet keeps its rows while it slides away (a closing sheet keeps what
  // it shows until it is gone).
  const shownReview = useRef<ReviewInput | null>(null);
  if (review) shownReview.current = review;
  const reviewLabel = t("component.SendReviewSheet.review");
  return (
    <>
      <DsSheetHost visible={visible} onClose={onClose} mode="full">
        {/* The top bar says who is paid. */}
        <SendToTopbar
          header={header}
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
              figure={figure}
              figureA11y={figureA11y}
              from={<SendFixedBalance label={from.label} value={from.value} image={from.image} />}
              message={message}
            />

            <View direction="column" align="stretch" justify="end" gap="lg">
              <AmountKeypad
                compact={keypadFit.compact}
                onLayout={keypadFit.onKeypadLayout}
                onDigit={(digit) => !pricing && !sending && onDigit(digit)}
                onDecimal={() => !pricing && !sending && onDecimal()}
                onDelete={() => !pricing && !sending && onDelete()}
              />
            </View>
          </View>
        </Scroll>

        <AppFooter>
          <Button
            size="lg"
            variant="solid"
            accent="lilac"
            disabled={disabled || block !== null || pricing || sending}
            onPress={onReview}
            accessibilityLabel={block ?? reviewLabel}
          >
            {/* Asking for the price says so (operation.html: a wait is the
                pressed button, with a word on it). */}
            {pricing ? <ButtonIcon name="spinner" /> : null}
            <ButtonText>
              {pricing ? t("component.SendReviewSheet.preparing") : (block ?? reviewLabel)}
            </ButtonText>
          </Button>
        </AppFooter>
      </DsSheetHost>
      {shownReview.current ? (
        <SendReviewSheet
          visible={visible && review !== null}
          onClose={onCloseReview}
          review={shownReview.current}
          pending={sending}
          onConfirm={onSend}
        />
      ) : null}
    </>
  );
}
