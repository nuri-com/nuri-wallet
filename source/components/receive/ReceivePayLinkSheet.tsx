// @screen receive.pay-link
// "Payment link" (home-receive-add.html): a line on what the link does, the
// outline card with the QR (for a phone camera, not a bitcoin wallet) and the
// link with its copy button; Copy and Share at the bottom. The page's
// "Receive as" and amount rows are left out: Receive as does not work today,
// and a link with an amount is a euro link, so the amount goes with it. The
// link with a set currency and amount stays in Settings.
import { useState } from "react";
import { Share } from "react-native";
import { Button, ButtonText, Scroll, Text, View } from "@ds";

import AppFooter from "../AppFooter";
import DsSheetHost from "../DsSheetHost";
import { BackTop, DetailRow, InfoCard, QrSquare } from "./ReceiveParts";
import { copyToClipboard } from "../../lib/copyToClipboard";
import { t } from "../../lib/i18n";

const K = "screen.Receive";

type Props = {
  visible: boolean;
  onBack: () => void;
  onClose: () => void;
  link: string;
};

export default function ReceivePayLinkSheet({ visible, onBack, onClose, link }: Props) {
  const [copied, setCopied] = useState(false);
  const shown = link.replace(/^https?:\/\//, "");
  const copy = async () => {
    if (await copyToClipboard(link)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <BackTop title={t(`${K}.payLinkTitle`)} onBack={onBack} />
      <Scroll safeAreaBottom={false}>
        <View direction="column" align="stretch" gap="lg" paddingX="lg" paddingBottom="lg">
          <Text size="md" muted>
            {t(`${K}.payLinkBody`)}
          </Text>
          <InfoCard>
            <QrSquare value={link} />
            <Text size="sm" muted align="center">
              {t(`${K}.payLinkQrHint`)}
            </Text>
            <DetailRow
              label={t(`${K}.link`)}
              value={shown}
              action={{
                icon: copied ? "check-circle" : "copy",
                onPress: () => void copy(),
                a11y: t("common.copy"),
              }}
            />
          </InfoCard>
        </View>
      </Scroll>
      <AppFooter>
        <View direction="row" gap="sm" distribute="even">
          <Button size="lg" variant="soft" onPress={() => void copy()}>
            <ButtonText>{t("common.copy")}</ButtonText>
          </Button>
          <Button
            size="lg"
            variant="solid"
            accent="neutral"
            onPress={() => void Share.share({ message: link }).catch(() => {})}
          >
            <ButtonText>{t("common.share")}</ButtonText>
          </Button>
        </View>
      </AppFooter>
    </DsSheetHost>
  );
}
