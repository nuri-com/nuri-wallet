// @screen receive.menu
// Receive's first screen (home-receive-add.html): Close top left, the large
// heading, then the soft card of choices.
//
// Your username on its own card (with copy) for Nuri users, who can pay you in
// any currency by name, then From a bitcoin wallet, From your bank and Via
// payment link. No username: no name card and no link. The page's Add money
// screen is not built: the home has no Add money button and its bank choice
// lives here (Lennard, 24 Nov 2026).
import { useState } from "react";
import { IconButton, Scroll, Text, View } from "@ds";

import DsSheetHost from "../DsSheetHost";
import { ChoiceCard, HeadingTop } from "./ReceiveParts";
import { copyToClipboard } from "../../lib/copyToClipboard";
import { t } from "../../lib/i18n";
import { BTC_LOGO } from "../../lib/railMarks";

const K = "screen.Receive";

export type ReceiveMenuChoice = "bitcoin" | "link" | "bank";

type Props = {
  visible: boolean;
  onClose: () => void;
  onSelect: (choice: ReceiveMenuChoice) => void;
  username: string | null;
  hasPayLink: boolean;
};

export default function ReceiveMenuScreen({
  visible,
  onClose,
  onSelect,
  username,
  hasPayLink,
}: Props) {
  const [copied, setCopied] = useState(false);
  const items = [
    {
      key: "bitcoin",
      icon: "bitcoin" as const,
      logo: BTC_LOGO,
      label: t(`${K}.fromBitcoinWallet`),
      hint: t(`${K}.fromBitcoinWalletHint`),
    },
    {
      key: "bank",
      icon: "bank" as const,
      label: t(`${K}.fromBank`),
      hint: t(`${K}.fromBankHint`),
    },
    ...(hasPayLink
      ? [
          {
            key: "link",
            icon: "share" as const,
            label: t(`${K}.viaPayLink`),
            hint: t(`${K}.viaPayLinkHint`),
          },
        ]
      : []),
  ];

  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="full">
      <HeadingTop title={t("actions.receive")} onClose={onClose} />
      <Scroll safeAreaBottom>
        <View direction="column" align="stretch" gap="md" paddingX="lg" paddingBottom="lg">
          {username ? (
            <View variant="soft" radius="lg" padding="lg" direction="row" align="center" gap="md">
              <View direction="column" fill="grow-shrink" gap="xs">
                <Text size="sm" muted>
                  {t(`${K}.yourUsername`)}
                </Text>
                <Text size="lg" emphasis flow="truncate" lines={1}>
                  {`@${username}`}
                </Text>
              </View>
              <IconButton
                icon={copied ? "check-circle" : "copy"}
                variant="ghost"
                accessibilityLabel={t("common.copy")}
                onPress={() => {
                  void copyToClipboard(`@${username}`).then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
                }}
              />
            </View>
          ) : null}
          <ChoiceCard items={items} onSelect={(key) => onSelect(key as ReceiveMenuChoice)} />
        </View>
      </Scroll>
    </DsSheetHost>
  );
}
