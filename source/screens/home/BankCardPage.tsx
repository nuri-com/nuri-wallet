// screens/home/BankCardPage.tsx
// The Bank & card page (home.html, "bank & card · the page"), opened from the
// home's Bank & card card. Close docked on the right; the title rides a
// transparent bar as the first row of the scroll and goes away with the
// content. Then the balance, Top up and Withdraw (round actions, as the
// home's), the Nuri Visa Debit card, and the card's rows: Card details,
// Freeze card, IBAN and bank details. No history and no Send here: paying
// someone from the account starts from the home's Send.
import type { ReactNode } from "react";

import {
  Dock,
  Header,
  IconButton,
  Image,
  List,
  ListAction,
  ListActionText,
  ListActionTrailIcon,
  ListSwitch,
  ListSwitchText,
  Scroll,
  Text,
  Topbar,
  TopbarCenter,
  TopbarLeading,
  TopbarTrailing,
  View,
} from "@ds";

import DsSheetHost from "../../components/DsSheetHost";
import HomeActions from "../../components/HomeActions";
import { t } from "../../lib/i18n";

const VISA_DEBIT_CARD = require("../../assets/cards/nuri-visa-debit.png");
const K = "screen.BankCardPage";

type Props = {
  visible: boolean;
  onClose: () => void;
  /** The account's balance, as the home's card states it. */
  balance: string;
  onTopUp: () => void;
  onWithdraw: () => void;
  onCardDetails: () => void;
  onBankDetails: () => void;
  /** The bank details need the IBAN, which can come after the card. */
  bankReady: boolean;
  /** Null while the card's state is unknown: the switch is not offered. */
  frozen: boolean | null;
  onToggleFreeze: () => void;
  /** Money the page offers back (the card's other currency), above the rows. */
  extra?: ReactNode;
};

export default function BankCardPage({
  visible,
  onClose,
  balance,
  onTopUp,
  onWithdraw,
  onCardDetails,
  onBankDetails,
  bankReady,
  frozen,
  onToggleFreeze,
  extra,
}: Props) {
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      {/* home.html "bank & card · the page": Close docked over the content,
          and the title in the scroll's first bar, so both share one row and
          the title goes away with the content while Close stays. */}
      <Dock edge="top">
        <Header safeAreaTop chrome="transparent" safeAreaChrome="canvas">
          <Topbar surface="transparent">
            <TopbarLeading />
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
      </Dock>
      <Scroll safeAreaBottom>
        <View direction="column" align="stretch" fill="grow">
          <Header safeAreaTop chrome="transparent">
            <Topbar surface="transparent">
              <TopbarLeading />
              <TopbarCenter>
                <Text size="lg" emphasis align="center">
                  {t(`${K}.title`)}
                </Text>
              </TopbarCenter>
              <TopbarTrailing />
            </Topbar>
          </Header>
          <View
            direction="column"
            align="stretch"
            justify="start"
            gap="lg"
            paddingY="md"
            fill="grow"
          >
            <View direction="column" align="center" paddingX="lg" paddingY="lg">
              <Text size="3xl" align="center">
                {balance}
              </Text>
            </View>
            <HomeActions
              centered
              actions={[
                {
                  key: "topup",
                  icon: "plus",
                  label: t("screen.MoveSheet.titleTopUp"),
                  solid: true,
                  onPress: onTopUp,
                },
                {
                  key: "withdraw",
                  icon: "minus",
                  label: t("screen.HomeScreen.withdraw"),
                  solid: true,
                  onPress: onWithdraw,
                },
              ]}
            />
            <View paddingX="lg">
              <View radius="md" clip>
                <Image source={VISA_DEBIT_CARD} fit="cover" aspectRatio="card" />
              </View>
            </View>
            {extra}
            <List>
              <ListAction accessibilityLabel={t(`${K}.cardDetails`)} onPress={onCardDetails}>
                <ListActionText>{t(`${K}.cardDetails`)}</ListActionText>
                <ListActionTrailIcon name="chevron-right" />
              </ListAction>
              {frozen === null ? null : (
                <ListSwitch accent="lilac" checked={frozen} onPress={onToggleFreeze}>
                  <ListSwitchText>{t(`${K}.freeze`)}</ListSwitchText>
                </ListSwitch>
              )}
              <ListAction
                accessibilityLabel={t(`${K}.bankDetails`)}
                disabled={!bankReady}
                onPress={onBankDetails}
              >
                <ListActionText>{t(`${K}.bankDetails`)}</ListActionText>
                {bankReady ? <ListActionTrailIcon name="chevron-right" /> : null}
              </ListAction>
            </List>
          </View>
        </View>
      </Scroll>
    </DsSheetHost>
  );
}
