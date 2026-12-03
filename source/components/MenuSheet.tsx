// components/MenuSheet.tsx
// A short menu as a bottom sheet (operation.html "Exchange", send.html "New
// recipient"): the title and Close in the bar, md under it, then rows with a
// soft glyph (or a logo), a muted second line when there is one, and an arrow
// when the row opens another screen. No separators.
import type { ImageSourcePropType } from "react-native";

import {
  Header,
  IconButton,
  type IconName,
  List,
  ListAction,
  ListActionLeadingAvatar,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  Scroll,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";

import DsSheetHost from "./DsSheetHost";
import { t } from "../lib/i18n";

export type MenuSheetItem<K extends string> = {
  key: K;
  label: string;
  sublabel?: string;
  icon?: IconName;
  image?: ImageSourcePropType;
  disabled?: boolean;
};

type Props<K extends string> = {
  visible: boolean;
  onClose: () => void;
  title: string;
  items: MenuSheetItem<K>[];
  onSelect: (key: K) => void;
  /** A select rather than a menu: the current row carries the check and no
   * row an arrow, since picking only sets a value (send.html "Pay from"). */
  selected?: K;
};

export default function MenuSheet<K extends string>({
  visible,
  onClose,
  title,
  items,
  onSelect,
  selected,
}: Props<K>) {
  return (
    <DsSheetHost visible={visible} onClose={onClose} mode="sheet">
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{title}</TopbarTitle>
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
        <View direction="column" align="stretch" gap="md" paddingTop="md" paddingBottom="lg">
          <List>
            {items.map((item) => (
              <ListAction
                key={item.key}
                accessibilityLabel={item.sublabel ? `${item.label}, ${item.sublabel}` : item.label}
                disabled={item.disabled}
                onPress={() => onSelect(item.key)}
              >
                {item.image ? (
                  <ListActionLeadingAvatar source={item.image} />
                ) : item.icon ? (
                  <ListActionLeadingAvatar name={item.icon} variant="soft" />
                ) : null}
                <ListActionText>{item.label}</ListActionText>
                {item.sublabel ? <ListActionTextMuted>{item.sublabel}</ListActionTextMuted> : null}
                {selected !== undefined ? (
                  item.key === selected ? (
                    <ListActionTrailIcon name="check-circle" />
                  ) : null
                ) : item.disabled ? null : (
                  <ListActionTrailIcon name="chevron-right" />
                )}
              </ListAction>
            ))}
          </List>
        </View>
      </Scroll>
    </DsSheetHost>
  );
}
