// components/MoneyFigureCard.tsx
// The amount a screen is about, on one soft card: the money's mark, the figure
// large on one line, its value in the display currency muted under it (Money
// found and You got paid, Lennard, 24 Nov 2026; replaces a wrapping
// "USD 198.45 ≈ EUR 180.57" under a display-type title).
import { IconAvatar, Text, View } from "@ds";

type Props = {
  amount: string;
  /** The value in the display currency, when it differs and is known. */
  detail?: string | null;
  /** The flag or rail logo of the money. */
  logo?: number | null;
};

export default function MoneyFigureCard({ amount, detail, logo }: Props) {
  return (
    <View variant="soft" radius="lg" padding="lg" direction="column" align="center" gap="xs">
      {logo ? <IconAvatar size="sm" source={logo} /> : null}
      <Text size="3xl" align="center" flow="truncate" lines={1}>
        {amount}
      </Text>
      {detail ? (
        <Text size="md" muted align="center">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}
