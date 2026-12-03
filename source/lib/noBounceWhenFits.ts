import type { ScrollView } from "react-native";

/**
 * A `ref` for a screen's `Scroll` whose content is meant to fit (an amount
 * screen: figure, keypad, button). iOS rubber-bands a vertical scroll view
 * even when nothing overflows, so a screen that fits could still be dragged
 * around. This turns that off; a screen too short for its content still
 * scrolls and bounces as usual. The DS Scroll has no prop for it, so it is
 * set on the native view. No-op on Android and web, which do not do this.
 */
export function noBounceWhenFits(scroll: ScrollView | null): void {
  (scroll as { setNativeProps?: (props: object) => void } | null)?.setNativeProps?.({
    alwaysBounceVertical: false,
  });
}
