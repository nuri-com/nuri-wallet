// components/HomeActions.tsx
// Round actions with their name under each (home.html), drawn larger than
// the page (feedback 23 Nov 2026: "buttons and type too small and fiddly"):
// a 60 circle (the DS xl size; the DS IconButton has only its 48 size, so the
// circle is a DS Pressable) with a 28 glyph, over an md emphasis label. All
// soft; on the home they share the row evenly, on the Bank & card page Top up
// and Withdraw sit together in the middle. Only the circle is pressable.
import { type IconName, NuriIcon, Pressable, Text, useNuriTheme, View } from "@ds";

export type HomeAction = {
  key: string;
  icon: IconName;
  label: string;
  onPress: () => void;
};

export default function HomeActions({
  actions,
  centered = false,
}: {
  actions: HomeAction[];
  /** Together in the middle, xl apart (the Bank & card page), not spread. */
  centered?: boolean;
}) {
  const theme = useNuriTheme();
  return (
    <View
      direction="row"
      align="start"
      {...(centered
        ? { justify: "center" as const, gap: "xl" as const }
        : { distribute: "even" as const })}
      paddingX="sm"
    >
      {actions.map((action) => (
        <View key={action.key} direction="column" align="center" gap="sm">
          <Pressable
            // biome-ignore lint/a11y/useSemanticElements: a React Native Pressable, not a DOM element; the role makes screen readers announce it as a button.
            role="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            width="xl"
            height="xl"
            radius="full"
            align="center"
            justify="center"
            variant="soft"
            pressColor
            pressScale
          >
            <NuriIcon name={action.icon} dimension={28} color={theme.text.primary} />
          </Pressable>
          <Text size="md" emphasis align="center">
            {action.label}
          </Text>
        </View>
      ))}
    </View>
  );
}
