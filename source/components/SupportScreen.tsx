// @screen app.support
// Support: how to reach us (WhatsApp with a draft naming the user, email) and Share logs, which sends the
// diagnostic dump to support, with the app version at the bottom. Opened app-wide over EventBus ("support:open")
// from the support buttons, eSIM order help, a swap's or failed move's details,
// and by App after a blocked restore at sign-in.
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import {
  List,
  ListAction,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  ListSeparator,
  Scroll,
  Separator,
  Text,
  View,
} from "@ds";
import DsSheetHost from "./DsSheetHost";
import { HeadingTop } from "./receive/ReceiveParts";
import { SUPPORT_EMAIL, SUPPORT_WHATSAPP_NUMBER } from "../config/endpoints";
import { t } from "../lib/i18n";
import { getAppVersion } from "../lib/loadedAppVersion";
import { getOrCreateNostrKeypair, isUsableNostrKeypair } from "../lib/nostr/nostr";
import { SUPPORT_PUBKEY } from "../lib/nostr/supportPubkey";
import { supportUsername, supportWhatsAppUrl } from "../lib/support/whatsappDraft";
import { getEthereumAddress } from "../lib/secureKeyStorage";
import { sendSupportDump } from "../services/support/SupportDumpService";

const K = "screen.SupportScreen";

type ShareState = "idle" | "sending" | "sent" | "failed";

type Props = {
  visible: boolean;
  onClose: () => void;
  /** The signed-in account's username for the WhatsApp draft; null when none is known. */
  username?: string | null;
  /** Whether a wallet is open in the app now; the draft names nobody otherwise. */
  sessionActive?: boolean;
};

export default function SupportScreen({
  visible,
  onClose,
  username = null,
  sessionActive = false,
}: Props) {
  const [share, setShare] = useState<ShareState>("idle");
  const sending = useRef(false);

  useEffect(() => {
    if (!visible && !sending.current) setShare("idle");
  }, [visible]);

  // The wallet's own Nostr key and address, as the chat sent them, so the
  // logs land in the user's existing support thread. With no wallet key on the
  // device (a restore blocked at sign-in) the dump goes with a one-off key.
  const shareLogs = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    setShare("sending");
    try {
      const keys = await getOrCreateNostrKeypair().catch((): null => null);
      const eoa = await getEthereumAddress().catch((): null => null);
      const sent = await sendSupportDump({
        supportPubkey: SUPPORT_PUBKEY,
        senderKeypair: keys && isUsableNostrKeypair(keys) ? keys : undefined,
        senderIdentifierOverride: eoa || undefined,
        includePersonalData: true,
        appSnapshot: { activeTab: "support" },
      });
      setShare(sent.relaysAckedOk > 0 ? "sent" : "failed");
    } catch (error) {
      console.warn("[SupportScreen] share logs failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      setShare("failed");
    } finally {
      sending.current = false;
    }
  }, []);

  const shareStatus =
    share === "sending"
      ? t(`${K}.shareLogsSending`)
      : share === "sent"
        ? t(`${K}.shareLogsSent`)
        : share === "failed"
          ? t(`${K}.shareLogsFailed`)
          : null;

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <HeadingTop title={t(`${K}.title`)} onClose={onClose} />
      <Scroll safeAreaBottom>
        <View direction="column" align="stretch" paddingBottom="lg">
          <List>
            <ListAction
              accessibilityLabel={`${t(`${K}.whatsapp`)}, ${SUPPORT_WHATSAPP_NUMBER}`}
              onPress={() =>
                void Linking.openURL(supportWhatsAppUrl(supportUsername(username, sessionActive)))
              }
            >
              <ListActionText>{t(`${K}.whatsapp`)}</ListActionText>
              <ListActionTextMuted>{SUPPORT_WHATSAPP_NUMBER}</ListActionTextMuted>
              <ListActionTrailIcon name="chevron-right" />
            </ListAction>
            <ListSeparator />
            <ListAction
              accessibilityLabel={`${t(`${K}.email`)}, ${SUPPORT_EMAIL}`}
              onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)}
            >
              <ListActionText>{t(`${K}.email`)}</ListActionText>
              <ListActionTextMuted>{SUPPORT_EMAIL}</ListActionTextMuted>
              <ListActionTrailIcon name="chevron-right" />
            </ListAction>
            <ListSeparator />
            <ListAction accessibilityLabel={t(`${K}.shareLogs`)} onPress={() => void shareLogs()}>
              <ListActionText>{t(`${K}.shareLogs`)}</ListActionText>
              {shareStatus ? <ListActionTextMuted>{shareStatus}</ListActionTextMuted> : null}
              <ListActionTrailIcon name={share === "sent" ? "check-circle" : "share"} />
            </ListAction>
          </List>

          {/* The running version, the same value and footer as Settings (#2164),
              so support can ask for it on the screen the user is already on. */}
          <View paddingX="lg">
            <Separator ySpace="none" />
          </View>
          <View paddingX="lg">
            <Text size="sm" muted>
              {t("screen.Settings.version", { version: getAppVersion() })}
            </Text>
          </View>
        </View>
      </Scroll>
    </DsSheetHost>
  );
}
