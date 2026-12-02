// components/BankCardsCard.tsx
// The Bank & card card as one compact row (Lennard, 23 Nov 2026: home.html's
// 2:1 banner took 170 to 197 px and drew too much focus): our Nuri Visa card
// standing upright, small on the left (Lennard, 24 Nov 2026; the DS
// playground's vertical card), the text in the middle, the button on the right.
// Three states: active (the balance first, in the font of the wallet block's
// values, with "Bank & card" muted under it like the rows' second line;
// Lennard, 24 Nov 2026), not active (Activate, with the line saying why) and
// the identity check not finished (Continue, with its line). Settings shows
// the same card for its activation.
import { View as RNView } from "react-native";

import { Button, ButtonText, Image, Text, View } from "@ds";

const VISA_DEBIT_CARD = require("../assets/cards/nuri-visa-debit-vertical.png");

type Props = {
  title: string;
  /** Why to tap (not active, identity unfinished); none once active. */
  body?: string;
  /** The account's balance, shown first with the name under it (active only). */
  balance?: string | null;
  action: string;
  onPress: () => void;
};

export default function BankCardsCard({ title, body, balance, action, onPress }: Props) {
  return (
    <View direction="row" align="center" gap="md" chrome="strong" radius="lg" padding="md">
      {/* The card's column gets its width up front: Safari leaves an image
          with no width of its own at zero width. Upright card at 40 wide. */}
      <View radius="sm" clip>
        <RNView style={{ width: 40 }}>
          <Image source={VISA_DEBIT_CARD} fit="cover" aspectRatio="portrait" />
        </RNView>
      </View>
      {balance ? (
        <View direction="column" align="start" fill="grow-shrink">
          <Text size="md" emphasis>
            {balance}
          </Text>
          <Text size="sm" muted>
            {title}
          </Text>
        </View>
      ) : (
        <View direction="column" align="start" gap="xs" fill="grow-shrink">
          <Text size="md" emphasis>
            {title}
          </Text>
          {body ? (
            <Text size="sm" muted>
              {body}
            </Text>
          ) : null}
        </View>
      )}
      <Button variant="solid" size="sm" onPress={onPress}>
        <ButtonText>{action}</ButtonText>
      </Button>
    </View>
  );
}
