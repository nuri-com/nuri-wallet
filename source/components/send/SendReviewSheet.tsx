// components/send/SendReviewSheet.tsx
// A send's review, as a sheet over the amount screen (operation.html boards 2,
// 5, 7, 9): the title and Close in the bar, read-only rows (label over value,
// a muted tail on the value's line), then the button that sends. Nothing on
// it is pressable but Close and the button.
import { View as RNView } from "react-native";
import type { ReviewConsent, ReviewConsentState } from "../../services/auth/reviewConsent";
import ReviewPasskeyOverlay from "./ReviewPasskeyOverlay";
import SwapProviderNote from "./SwapProviderNote";
import { Fragment } from "react";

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
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";

import AppFooter from "../AppFooter";
import DsSheetHost from "../DsSheetHost";
import { t } from "../../lib/i18n";
import {
  type ReviewInput,
  type ReviewLabels,
  type ReviewRow,
  reviewRows,
} from "../../lib/send/reviewRows";

const K = "component.SendReviewSheet";

export const reviewLabels = (): ReviewLabels => ({
  to: t(`${K}.to`),
  invoice: t("screen.SendRecipientSheet.kindInvoice"),
  youSend: t(`${K}.youSend`),
  youPay: t(`${K}.youPay`),
  theyGet: t(`${K}.theyGet`),
  fee: t(`${K}.fee`),
  noFee: t(`${K}.noFee`),
});

type Props = {
  visible: boolean;
  onClose: () => void;
  review: ReviewInput;
  busy?: boolean;
  /** Confirmed and running: the button turns into its pending circle until the screen closes. */
  pending?: boolean;
  /** The payment is still being prepared behind the review: not tappable yet. */
  preparing?: boolean;
  /** The review's confirmation, when it prepares its payment ahead of the tap. */
  consent?: ReviewConsent | null;
  consentState?: ReviewConsentState | null;
  onConfirm: () => void;
  /** Paid through a third-party swap: the review says who carries it out (#2115). */
  viaSwap?: boolean;
};

export default function SendReviewSheet({
  visible,
  onClose,
  review,
  busy = false,
  pending = false,
  preparing = false,
  consent = null,
  consentState = null,
  onConfirm,
  viaSwap = false,
}: Props) {
  // An invoice is paid; everything else is sent (operator, 9 Nov).
  const verb = t(review.to.kind === "invoice" ? `${K}.pay` : `${K}.send`);
  const rows: ReviewRow[] = reviewRows(review, reviewLabels());
  return (
    <DsSheetHost visible={visible} onClose={pending ? () => {} : onClose} mode="sheet">
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{verb}</TopbarTitle>
          <TopbarTrailing>
            <IconButton
              icon="cross"
              variant="soft"
              accessibilityLabel={t("common.close")}
              disabled={pending}
              onPress={onClose}
            />
          </TopbarTrailing>
        </Topbar>
      </Header>
      <Scroll>
        <View direction="column" align="stretch" gap="md" paddingTop="sm" paddingBottom="xl">
          <List>
            {rows.map((row, index) => (
              <Fragment key={row.key}>
                {index > 0 ? <ListSeparator /> : null}
                {row.address ? (
                  // A list row keeps its value on one line; a whole address
                  // wraps, so its row is composed (sides and type as a row).
                  <View direction="column" align="stretch" gap="xs" paddingX="md" paddingY="sm">
                    <Text size="sm" muted>
                      {row.label}
                    </Text>
                    {row.text !== row.address ? (
                      <Text size="md" emphasis flow="truncate" lines={1}>
                        {row.text}
                      </Text>
                    ) : null}
                    <Text size="md" emphasis={row.text === row.address} flow="wrap">
                      {row.address}
                    </Text>
                  </View>
                ) : (
                  <ListItem>
                    <ListItemTextMuted>{row.label}</ListItemTextMuted>
                    <ListItemText>{row.text}</ListItemText>
                    {row.suffix ? <ListItemTextSuffix>{row.suffix}</ListItemTextSuffix> : null}
                  </ListItem>
                )}
              </Fragment>
            ))}
          </List>
          {viaSwap ? <SwapProviderNote /> : null}
        </View>
      </Scroll>
      <AppFooter canvas>
        <RNView>
          <Button
            size="lg"
            variant="solid"
            accent="lilac"
            disabled={busy || pending || preparing}
            onPress={onConfirm}
            accessibilityLabel={verb}
          >
            {/* Being prepared says so; confirmed is the bare pending circle,
                which stays until the send is out. */}
            {pending || preparing ? <ButtonIcon name="spinner" /> : null}
            {pending ? null : (
              <ButtonText>{preparing ? t("component.SendReviewSheet.preparing") : verb}</ButtonText>
            )}
          </Button>
          {pending || busy ? null : (
            <ReviewPasskeyOverlay consent={consent} state={consentState} label={verb} />
          )}
        </RNView>
      </AppFooter>
    </DsSheetHost>
  );
}
