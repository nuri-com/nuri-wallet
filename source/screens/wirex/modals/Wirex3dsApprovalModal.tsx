// @screen wirex.3ds-approval
// Purely presentational approval sheet for an in-app Wirex 3DS challenge, drawn
// like every review (Lennard, 24 Nov 2026): the title in the top row with
// Close, the shop, the amount and the card as rows, Approve and Decline under
// them. The deliberate per-challenge tap is the user's consent; Close dismisses
// without responding (as Android back always did), and the view auto-dismisses
// once the challenge is no longer pending. An accepted Approve keeps the sheet
// open on a confirmation until the user taps Done.
import type React from "react";
import { Fragment } from "react";
import {
  Button,
  ButtonText,
  Header,
  IconButton,
  List,
  ListItem,
  ListItemText,
  ListItemTextMuted,
  ListSeparator,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import AppFooter from "../../../components/AppFooter";
import DsSheetHost from "../../../components/DsSheetHost";
import { t } from "../../../lib/i18n";
import type { Wirex3dsChallenge } from "../../../services/wirex/WirexService";

const GLYPH: Record<string, string> = { EUR: "\u20ac", USD: "$", GBP: "\u00a3" };

/** "€ 64.90", or the code in front for a currency without a glyph here. */
function amountText(challenge: Wirex3dsChallenge): string | null {
  if (challenge.amount == null) return null;
  const code = challenge.currency ?? "";
  const mark = GLYPH[code.toUpperCase()] ?? code;
  return mark ? `${mark} ${challenge.amount}` : String(challenge.amount);
}

type Props = {
  visible: boolean;
  challenge: Wirex3dsChallenge | null;
  busy: boolean;
  approved: boolean;
  onApprove: () => void;
  onDecline: () => void;
  onDone: () => void;
  onClose: () => void;
};

const Wirex3dsApprovalModal: React.FC<Props> = ({
  visible,
  challenge,
  busy,
  approved,
  onApprove,
  onDecline,
  onDone,
  onClose,
}) => {
  const K = "screen.Wirex3dsApproval";
  const amount = challenge ? amountText(challenge) : null;
  const rows: [string, string][] = challenge
    ? [
        [t(`${K}.rowShop`), challenge.merchantName ?? t(`${K}.unknownMerchant`)],
        ...(amount ? [[t(`${K}.rowAmount`), amount] as [string, string]] : []),
        ...(challenge.cardLast4 != null
          ? [
              [t(`${K}.rowCard`), `Visa \u00b7\u00b7\u00b7${challenge.cardLast4}`] as [
                string,
                string,
              ],
            ]
          : []),
      ]
    : [];
  const close = approved ? onDone : onClose;
  return (
    <DsSheetHost visible={visible && challenge != null} onClose={close} mode="sheet">
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{t(approved ? `${K}.approvedTitle` : `${K}.title`)}</TopbarTitle>
          <TopbarTrailing>
            <IconButton
              icon="cross"
              variant="soft"
              accessibilityLabel={t("common.close")}
              disabled={busy}
              onPress={close}
            />
          </TopbarTrailing>
        </Topbar>
      </Header>
      <View direction="column" align="stretch" gap="md" paddingTop="sm" paddingBottom="lg">
        <List>
          {rows.map(([label, value], index) => (
            <Fragment key={label}>
              {index > 0 ? <ListSeparator /> : null}
              <ListItem>
                <ListItemTextMuted>{label}</ListItemTextMuted>
                <ListItemText>{value}</ListItemText>
              </ListItem>
            </Fragment>
          ))}
        </List>
        {approved ? (
          <View paddingX="lg">
            <Text size="md" muted>
              {t(`${K}.approvedMessage`)}
            </Text>
          </View>
        ) : null}
      </View>
      <AppFooter>
        {approved ? (
          <Button size="lg" variant="solid" accent="lilac" onPress={onDone}>
            <ButtonText>{t(`${K}.doneLabel`)}</ButtonText>
          </Button>
        ) : (
          <View direction="column" align="stretch" gap="md">
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              disabled={busy}
              onPress={onApprove}
              accessibilityLabel={t(`${K}.approveA11yLabel`)}
            >
              <ButtonText>{t(`${K}.approveLabel`)}</ButtonText>
            </Button>
            <Button
              size="lg"
              variant="soft"
              disabled={busy}
              onPress={onDecline}
              accessibilityLabel={t(`${K}.declineA11yLabel`)}
            >
              <ButtonText>{t(`${K}.declineLabel`)}</ButtonText>
            </Button>
          </View>
        )}
      </AppFooter>
    </DsSheetHost>
  );
};

export default Wirex3dsApprovalModal;
