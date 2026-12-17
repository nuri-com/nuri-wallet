/**
 * The app's way of offering a priced swap's alternatives: the best one stands
 * alone, and "Show more" at the end of the provider sentence opens the rest.
 *
 * The Move sheet's price list: a list that is open by default is a different
 * screen, not a variation of this one.
 *
 * Stateless: the caller owns the selection and whether the list is open, so
 * opening and closing it only shows or hides it, in place.
 */

import type { FC } from "react";
import { Text as RNText } from "react-native";
import { NuriIcon, NuriScope, Pressable, Text, useNuriTheme, View } from "@ds";
import { t } from "../lib/i18n";

export type SwapRouteChoice = {
  id: string;
  label: string;
  sublabel?: string | null;
  /** Visible but not selectable (route exists, not yet executable). */
  disabled?: boolean;
};

type Props = {
  options: SwapRouteChoice[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Provider limits text — only shown inside the expanded list. */
  limitsText?: string | null;
  /** "Show less": hides the list again and nothing else. */
  onCollapse: () => void;
};

const AccentText: FC<{ label: string; onPress: () => void }> = ({ label, onPress }) => {
  const theme = useNuriTheme();
  return (
    <RNText
      accessibilityRole="button"
      onPress={onPress}
      suppressHighlighting
      style={{ color: theme.surface.solid.bg }}
    >
      {label}
    </RNText>
  );
};

/**
 * "Show more" / "Show less" in the app's accent. Raw text so it flows inline at
 * the end of the sentence it sits in, in that sentence's type.
 */
export const SwapRouteToggle: FC<{ label: string; onPress: () => void }> = (props) => (
  <NuriScope accent="lilac">
    <AccentText {...props} />
  </NuriScope>
);

const SwapRouteChoices: FC<Props> = ({ options, selectedId, onSelect, limitsText, onCollapse }) => {
  if (options.length < 2) return null;
  return (
    <View direction="column" align="stretch" gap="sm">
      {limitsText ? (
        <Text size="sm" muted align="center">
          {limitsText}
        </Text>
      ) : null}
      {options.map((route) => {
        const selected = route.id === selectedId;
        return (
          <Pressable
            key={route.id}
            selected={selected}
            accessibilityLabel={route.label}
            disabled={route.disabled}
            onPress={() => onSelect?.(route.id)}
            variant={selected ? "outline" : "soft"}
            radius="lg"
            paddingY="lg"
            paddingX="lg"
            direction="row"
            align="center"
            justify="between"
            gap="md"
            pressColor
            disabledOpacity
          >
            {/* fill="grow" so a wrapping sublabel shrinks INSIDE the row instead
                of pushing the check icon out of the card. */}
            <View direction="column" align="start" gap="xs" fill="grow">
              <Text size="md" emphasis>
                {route.label}
              </Text>
              {route.sublabel ? (
                <Text size="md" muted>
                  {route.sublabel}
                </Text>
              ) : null}
            </View>
            {selected ? <NuriIcon name="check-circle" /> : null}
          </Pressable>
        );
      })}
      <Text size="sm" align="center">
        <SwapRouteToggle label={t("swap.route.showLess")} onPress={onCollapse} />
      </Text>
    </View>
  );
};

export default SwapRouteChoices;
