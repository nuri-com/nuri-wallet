// components/wirex/WirexSecretCard.tsx
// The small card that holds the card number, expiry and CVV drawn by Wirex's
// PCI SDK (#2070), on native and web alike: the DS neutral soft surface, so
// it reads as a card of its own rather than as rows of the list below it.
//
// With `onPress` the whole card is a button: tapping it shows the values again
// once they have hidden themselves.
import type { ReactNode } from "react";
import { NuriScope, Pressable, View } from "@ds";

export default function WirexSecretCard({
  children,
  onPress,
  accessibilityLabel,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  return (
    <NuriScope accent="neutral">
      {onPress ? (
        <Pressable
          variant="soft"
          radius="lg"
          padding="lg"
          direction="column"
          align="stretch"
          gap="lg"
          onPress={onPress}
          accessibilityLabel={accessibilityLabel}
        >
          {children}
        </Pressable>
      ) : (
        <View variant="soft" radius="lg" padding="lg" direction="column" align="stretch" gap="lg">
          {children}
        </View>
      )}
    </NuriScope>
  );
}
