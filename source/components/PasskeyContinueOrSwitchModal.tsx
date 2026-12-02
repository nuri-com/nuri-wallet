// @screen auth.continue-or-switch
// "Choose a wallet" as a choice sheet (Lennard, 24 Nov 2026): the title in the
// top row with Close, then the two ways in as rows, the wallet this phone used
// last and another passkey, instead of two big buttons.
import type React from "react";
import { Fragment } from "react";

import {
  Header,
  IconAvatar,
  IconButton,
  NuriIcon,
  Pressable,
  Separator,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import { t } from "../lib/i18n";
import DsSheetHost from "./DsSheetHost";

type Props = {
  visible: boolean;
  displayName: string;
  onContinue: () => void;
  onUseOther: () => void;
  onClose: () => void;
};

const K = "screen.PasskeyContinueOrSwitchModal";

const PasskeyContinueOrSwitchModal: React.FC<Props> = ({
  visible,
  displayName,
  onContinue,
  onUseOther,
  onClose,
}) => {
  const rows = [
    {
      key: "continue",
      icon: "nuri" as const,
      label: displayName,
      a11y: t(`${K}.continueWith`, { name: displayName }),
      onPress: onContinue,
    },
    {
      key: "other",
      icon: "plus" as const,
      label: t(`${K}.useOtherPasskey`),
      a11y: t(`${K}.useOtherPasskey`),
      onPress: onUseOther,
    },
  ];
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="sheet">
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{t(`${K}.title`)}</TopbarTitle>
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
      <View paddingX="lg" paddingTop="sm" paddingBottom="xl">
        <View variant="soft" radius="lg" paddingX="md" direction="column" align="stretch">
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              {index > 0 ? <Separator /> : null}
              {/* biome-ignore lint/a11y/useSemanticElements: the DS Pressable is the row's button */}
              <Pressable
                role="button"
                onPress={row.onPress}
                accessibilityLabel={row.a11y}
                direction="row"
                align="center"
                gap="md"
                paddingY="md"
              >
                <IconAvatar icon={row.icon} variant="outline" />
                <View direction="column" fill="grow-shrink">
                  <Text size="md" flow="truncate" lines={1}>
                    {row.label}
                  </Text>
                </View>
                <NuriIcon name="chevron-right" />
              </Pressable>
            </Fragment>
          ))}
        </View>
      </View>
    </DsSheetHost>
  );
};

export default PasskeyContinueOrSwitchModal;
