// components/WalletBlock.tsx
// The wallet block on the home (home.html): the wallet's balances in one box
// on the strong surface, no chevron; a row opens the transaction history
// (#2055: easier to find than in the menu). A small
// avatar and the name on the left; on the right the value with, for bitcoin,
// its sats muted under it (Lennard, 23 Nov 2026: beside the name the sats ran
// into the value on a small phone). Rows are separated by a hairline in an sm-high band. The DS has no
// static list row, so the rows are composed from views, as the page does.
import { Fragment } from "react";
import type { ImageSourcePropType } from "react-native";

import { IconAvatar, Pressable, Separator, Text, View } from "@ds";

export type WalletBlockRow = {
  key: string;
  image: ImageSourcePropType;
  label: string;
  /** The quantity under the value (bitcoin's sats), muted. */
  detail?: string | null;
  /** The value on the right. */
  value: string;
};

type Props = {
  rows: WalletBlockRow[];
  /** A tap on a row opens the transaction history (#2055); with its label. */
  onRowPress?: () => void;
  rowPressLabel?: string;
};

export default function WalletBlock({ rows, onRowPress, rowPressLabel }: Props) {
  return (
    <View chrome="strong" radius="lg" paddingX="lg" paddingY="lg">
      <View direction="column" gap="sm" fill="grow">
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            {index > 0 ? (
              <View direction="column" justify="center" height="sm">
                <Separator ySpace="none" />
              </View>
            ) : null}
            <Pressable
              // biome-ignore lint/a11y/useSemanticElements: a React Native Pressable, not a DOM element; the role makes screen readers announce it as a button.
              role="button"
              disabled={!onRowPress}
              onPress={onRowPress}
              accessibilityLabel={
                rowPressLabel ? `${row.label}, ${row.value}. ${rowPressLabel}` : undefined
              }
              direction="row"
              justify="between"
              align="center"
              gap="md"
              pressColor
            >
              <View direction="row" gap="sm" align="center" fill="grow-shrink">
                <IconAvatar size="sm" source={row.image} />
                <Text size="md" emphasis flow="truncate" lines={1}>
                  {row.label}
                </Text>
              </View>
              <View direction="column" align="end">
                <Text size="md" emphasis>
                  {row.value}
                </Text>
                {row.detail ? (
                  <Text size="sm" muted>
                    {row.detail}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          </Fragment>
        ))}
      </View>
    </View>
  );
}
