// components/send/SwapProviderNote.tsx
// The note under a swap's review rows (#2115): the swap is carried out by a
// third-party provider, not by Nuri. An information mark and one muted line.
import { View as RNView, StyleSheet } from "react-native";
import { NuriIcon, Text, useNuriTheme, View } from "@ds";
import { t } from "../../lib/i18n";

export default function SwapProviderNote() {
  const theme = useNuriTheme();
  return (
    <View direction="row" align="center" justify="center" gap="xs" paddingX="md">
      {/* The DS has no "i" glyph: its circled "!" turned upside down is one.
          A raw view because the DS models no rotation. */}
      <RNView style={styles.infoMark}>
        <NuriIcon name="warning-circle" color={theme.text.muted} dimension={14} />
      </RNView>
      <Text size="sm" muted flow="truncate" lines={1}>
        {t("swap.route.thirdParty")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  infoMark: { transform: [{ rotate: "180deg" }] },
});
