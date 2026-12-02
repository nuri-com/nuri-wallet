// The home's one top-right button (Lennard, 23 Nov 2026): home.html puts the
// history button and the profile side by side 6 px apart, and on a phone the
// two were easy to mix up. One button now: the settings icon, a spinner while
// a payment is in progress (the history's pending mark), support's unread
// badge on it. A tap opens two larger pills under it, Transaction history
// and Settings; a tap anywhere else closes them.
import { useRef, useState } from "react";
import { Modal, Pressable as RNPressable, View as RNView, useWindowDimensions } from "react-native";
import { Button, ButtonIcon, ButtonText, IconButton } from "@ds";

import NotificationBadge from "./NotificationBadge";
import { t } from "../lib/i18n";

type Props = {
  paymentInProgress: boolean;
  supportUnread: number;
  onHistory: () => void;
  onSettings: () => void;
};

type Anchor = { top: number; right: number };

export default function HomeMenuButton({
  paymentInProgress,
  supportUnread,
  onHistory,
  onSettings,
}: Props) {
  const ref = useRef<RNView>(null);
  const { width } = useWindowDimensions();
  const [anchor, setAnchor] = useState<Anchor | null>(null);

  const open = () => {
    const node = ref.current;
    if (!node) return;
    node.measureInWindow((x, y, w, h) => {
      setAnchor({ top: y + h + 6, right: Math.max(0, width - (x + w)) });
    });
  };
  const pick = (go: () => void) => {
    setAnchor(null);
    go();
  };

  return (
    <>
      <RNView ref={ref} collapsable={false}>
        <IconButton
          icon={paymentInProgress ? "spinner" : "settings"}
          variant="soft"
          accessibilityLabel={
            paymentInProgress
              ? t("screen.HomeScreen.historyInProgressA11yLabel")
              : t("screen.HomeScreen.settingsA11yLabel")
          }
          onPress={open}
        />
        <NotificationBadge count={supportUnread} />
      </RNView>
      <Modal
        visible={anchor !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setAnchor(null)}
      >
        {/* A light dim, so the pills read over the total under them. */}
        <RNPressable
          style={{ flex: 1, backgroundColor: "rgba(0, 0, 0, 0.18)" }}
          onPress={() => setAnchor(null)}
          accessibilityLabel={t("common.close")}
        >
          {anchor ? (
            <RNView
              style={{
                position: "absolute",
                top: anchor.top,
                right: anchor.right,
                alignItems: "flex-end",
                gap: 6,
              }}
            >
              <RNView style={{ alignSelf: "flex-end" }}>
                <Button
                  size="lg"
                  variant="solid"
                  accent="neutral"
                  fill="hug"
                  accessibilityLabel={t("screen.AssetScreen.transactionHistory")}
                  onPress={() => pick(onHistory)}
                >
                  <ButtonIcon name={paymentInProgress ? "spinner" : "list-bullets"} />
                  <ButtonText>{t("screen.AssetScreen.transactionHistory")}</ButtonText>
                </Button>
              </RNView>
              <RNView style={{ alignSelf: "flex-end" }}>
                <Button
                  size="lg"
                  variant="solid"
                  accent="neutral"
                  fill="hug"
                  accessibilityLabel={t("screen.HomeScreen.settingsA11yLabel")}
                  onPress={() => pick(onSettings)}
                >
                  <ButtonIcon name="settings" />
                  <ButtonText>{t("screen.HomeScreen.settingsA11yLabel")}</ButtonText>
                </Button>
              </RNView>
            </RNView>
          ) : null}
        </RNPressable>
      </Modal>
    </>
  );
}
