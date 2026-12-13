// components/send/SendAmountHero.tsx
// The middle of every send amount screen (operation.html boards 1, 4, 6, 17-23):
// the figure centred (3xl, its currency glyph in front), for bitcoin the other
// unit flush under it as a ghost button with ⇅ that swaps the two, at the
// button text size, then the "From" chip (send.html "send · amount"). No
// balance line: a balance or limit that blocks the send is the button's label. A line shows under the
// chip only while there is something else to say (a failed send's reason, a
// price that changed).
import { type ReactNode, useRef } from "react";
import type { LayoutChangeEvent } from "react-native";

import { NuriIcon, Pressable, Text, type TypeSize, View } from "@ds";

import type { AmountMessage } from "../AmountDisplay";

type Props = {
  /** "€ 20.00", "₿ 21 210". */
  figure: string;
  figureSize?: TypeSize;
  /** How a screen reader says the figure (with its unit). */
  figureA11y: string;
  /** The other unit, tapping it types in that unit. */
  toggle?: { label: string; a11y: string; onPress: () => void; disabled?: boolean };
  /** The From chip. */
  from: ReactNode;
  message?: AmountMessage | null;
  /** The empty height around the content (lib/useKeypadFit: room for the full keys). */
  onSpare?: (spare: number) => void;
};

export default function SendAmountHero({
  figure,
  figureSize = "3xl",
  figureA11y,
  toggle,
  from,
  message,
  onSpare,
}: Props) {
  // The box grows to the room left; its content keeps its own height. The
  // difference is room the keypad could take back.
  const box = useRef(0);
  const inner = useRef(0);
  const report = () => {
    if (onSpare && box.current > 0 && inner.current > 0) onSpare(box.current - inner.current);
  };
  const onBox = (event: LayoutChangeEvent) => {
    box.current = event.nativeEvent.layout.height;
    report();
  };
  const onInner = (event: LayoutChangeEvent) => {
    inner.current = event.nativeEvent.layout.height;
    report();
  };
  return (
    <View direction="column" align="center" justify="center" fill="grow" onLayout={onBox}>
      <View direction="column" align="center" gap="sm" onLayout={onInner}>
        <View direction="column" align="center">
          <Text size={figureSize} align="center" accessibilityLabel={figureA11y}>
            {figure}
          </Text>
          {toggle ? (
            // The design's small ghost button, drawn from its parts so its
            // label can take the large button's type: no text on the screen
            // under the button text size (Emin, 24 Nov 2026, #1413).
            <Pressable
              // biome-ignore lint/a11y/useSemanticElements: a React Native Pressable, not a DOM element; the role makes screen readers announce it as a button.
              role="button"
              variant="ghost"
              radius="full"
              direction="row"
              align="center"
              gap="xs"
              paddingX="lg"
              minHeight="md"
              pressColor
              disabledOpacity
              disabled={toggle.disabled}
              onPress={toggle.onPress}
              accessibilityLabel={toggle.a11y}
            >
              <NuriIcon name="transfer-vertical" />
              <Text size="md" emphasis>
                {toggle.label}
              </Text>
            </Pressable>
          ) : null}
        </View>
        {/* No balance line (operation.html shows none; Lennard, 24 Nov
            2026): an amount over the balance is the button's label. */}
        {from}
        {message ? (
          <Text
            size="md"
            align="center"
            flow="wrap"
            {...(message.tone === "alert" ? { emphasis: true } : { muted: true })}
          >
            {message.text}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
