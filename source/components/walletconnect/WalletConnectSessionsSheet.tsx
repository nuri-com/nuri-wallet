// @screen walletconnect.sessions
// Sites connected to the wallet through WalletConnect, each with Disconnect.
import type React from "react";
import { useSyncExternalStore } from "react";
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
  Scroll,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import { Fragment } from "react";
import { t } from "../../lib/i18n";
import { WC_CHAIN_NAMES } from "../../lib/walletconnect/wcPolicy";
import { disconnectWalletConnectSession } from "../../services/walletconnect/WalletConnectService";
import { walletConnectStore } from "../../services/walletconnect/walletConnectStore";
import DsSheetHost from "../DsSheetHost";

const K = "screen.WalletConnect";

type Props = { visible: boolean; onClose: () => void };

const WalletConnectSessionsSheet: React.FC<Props> = ({ visible, onClose }) => {
  const { sessions } = useSyncExternalStore(
    walletConnectStore.subscribe,
    walletConnectStore.getSnapshot,
    walletConnectStore.getSnapshot,
  );
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="sheet">
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{t(`${K}.sitesTitle`)}</TopbarTitle>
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
      <Scroll safeAreaBottom>
        <View direction="column" align="stretch" gap="md" paddingTop="sm" paddingBottom="lg">
          {sessions.length === 0 ? (
            <View paddingX="lg">
              <Text size="md" muted>
                {t(`${K}.sitesEmpty`)}
              </Text>
            </View>
          ) : (
            <List>
              {sessions.map((session, index) => (
                <Fragment key={session.topic}>
                  {index > 0 ? <ListSeparator /> : null}
                  <ListItem>
                    <ListItemText>{session.site.name}</ListItemText>
                    <ListItemTextMuted>
                      {session.chains.map((c) => WC_CHAIN_NAMES[c] ?? String(c)).join(", ")}
                    </ListItemTextMuted>
                  </ListItem>
                  <View paddingX="lg" paddingBottom="sm">
                    <Button
                      size="sm"
                      variant="soft"
                      onPress={() => void disconnectWalletConnectSession(session.topic)}
                    >
                      <ButtonText>{t(`${K}.disconnect`)}</ButtonText>
                    </Button>
                  </View>
                </Fragment>
              ))}
            </List>
          )}
        </View>
      </Scroll>
    </DsSheetHost>
  );
};

export default WalletConnectSessionsSheet;
