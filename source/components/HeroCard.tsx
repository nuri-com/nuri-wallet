// components/HeroCard.tsx
// One soft card for what a screen you cannot leave is about: a picture (your
// avatar, the app icon), a line in bold and a muted line under it (Access
// wallet, Update required, Claim username; Lennard, 24 Nov 2026).
import { View as RNView } from "react-native";
import type { ImageSourcePropType } from "react-native";

import { Image, Text, View } from "@ds";

type Props = {
  image?: ImageSourcePropType | null;
  /** The app icon is a rounded square; an avatar is round. */
  square?: boolean;
  title: string;
  detail?: string | null;
};

export default function HeroCard({ image, square = false, title, detail }: Props) {
  return (
    <View variant="soft" radius="lg" padding="xl" direction="column" align="center" gap="sm">
      {image ? (
        <View radius={square ? "lg" : "full"} clip>
          {/* The picture's width up front: Safari leaves an image with no
              width of its own at zero width. */}
          <RNView style={{ width: 88 }}>
            <Image source={image} fit="cover" aspectRatio="square" />
          </RNView>
        </View>
      ) : null}
      <Text size="lg" emphasis align="center" flow="truncate" lines={1}>
        {title}
      </Text>
      {detail ? (
        <Text size="md" muted align="center">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}
