// @screen wirex.apple-wallet
// Manual "Add to Apple Wallet" helper. Wirex has no in-app card provisioning
// (PKAddPaymentPass), so this is a copy-the-number + deep-link-to-Wallet flow:
// the card shows in Wirex's PCI SDK rows (#2070), where the user copies the
// number (the app cannot read it), and the CTA opens the Wallet app, where the
// user pastes it to finish setup.
// SECURITY: no card data passes through this component.
import type React from "react";
import { useEffect, useState } from "react";
import {
  Button,
  ButtonIcon,
  ButtonText,
  Header,
  IconButton,
  Scroll,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import DsSheetHost from "../../../components/DsSheetHost";
import WirexCardSecretRows from "../../../components/wirex/WirexCardSecretRows";
import { t } from "../../../lib/i18n";
import AppFooter from "../../../components/AppFooter";

type Props = {
  visible: boolean;
  onClose: () => void;
  cardId: string | null;
  onOpenWallet: () => void;
};

const WALLET_FIELDS = ["pan", "expiry", "cvv"] as const;

const WirexAppleWalletModal: React.FC<Props> = ({ visible, onClose, cardId, onOpenWallet }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (visible) setFailed(false);
  }, [visible]);

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <Header safeAreaTop chrome="canvas">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{t("screen.CardScreen.appleWalletTitle")}</TopbarTitle>
          <TopbarTrailing>
            <IconButton
              icon="cross"
              variant="soft"
              accessibilityLabel={t("common.close")}
              onPress={onClose}
            />
          </TopbarTrailing>
        </Topbar>
      </Header>

      <Scroll>
        <View
          direction="column"
          align="stretch"
          justify="start"
          gap="xl"
          paddingX="lg"
          paddingBottom="lg"
          fill="grow"
        >
          {failed || !cardId ? (
            <Text size="md" muted>
              {t("screen.WirexCard.detailsError")}
            </Text>
          ) : visible ? (
            <WirexCardSecretRows
              cardId={cardId}
              fields={WALLET_FIELDS}
              onFailed={() => setFailed(true)}
              onCancelled={onClose}
            />
          ) : null}

          <View direction="column" align="stretch" gap="sm">
            <Text size="md">{t("screen.CardScreen.appleWalletInstruction1")}</Text>
            <Text size="md">{t("screen.CardScreen.appleWalletInstruction2")}</Text>
            <Text size="md">{t("screen.CardScreen.appleWalletInstruction3")}</Text>
          </View>
        </View>
      </Scroll>

      <AppFooter canvas>
        <Button
          size="lg"
          variant="solid"
          accent="neutral"
          onPress={onOpenWallet}
          accessibilityLabel={t("screen.CardScreen.appleWalletCta")}
        >
          <ButtonIcon name="wallet" />
          <ButtonText>{t("screen.CardScreen.appleWalletCta")}</ButtonText>
        </Button>
      </AppFooter>
    </DsSheetHost>
  );
};

export default WirexAppleWalletModal;
