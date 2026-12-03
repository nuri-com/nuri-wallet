import { useCallback, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";

import { INITIAL_KEYPAD_FIT, nextKeypadFit } from "../components/amountKeypadFit";
import { noBounceWhenFits } from "./noBounceWhenFits";

/**
 * Wires an amount screen to components/amountKeypadFit: pass `scrollRef` and
 * `onViewportLayout` to its `Scroll`, `onContentLayout` to the content stack directly inside it,
 * `compact` and `onKeypadLayout` to its `AmountKeypad`, and `onSpare` to its `SendAmountHero` (the
 * empty room around the amount, which lets the full keys come back).
 */
export function useKeypadFit(measureContent = true): {
  compact: boolean;
  /** A screen that fits does not rubber-band (lib/noBounceWhenFits). */
  scrollRef: typeof noBounceWhenFits;
  onViewportLayout: (event: LayoutChangeEvent) => void;
  onContentLayout: (event: LayoutChangeEvent) => void;
  onKeypadLayout: (event: LayoutChangeEvent) => void;
  onSpare: (spare: number) => void;
} {
  const [fit, setFit] = useState(INITIAL_KEYPAD_FIT);
  // Off while the screen shows something other than the keypad (a recipient
  // step's list): that height says nothing about whether the keypad fits.
  const measureContentRef = useRef(measureContent);
  measureContentRef.current = measureContent;
  const onViewportLayout = useCallback((event: LayoutChangeEvent) => {
    const viewportHeight = event.nativeEvent.layout.height;
    setFit((state) => nextKeypadFit(state, { viewportHeight }));
  }, []);
  const onContentLayout = useCallback((event: LayoutChangeEvent) => {
    if (!measureContentRef.current) return;
    const contentHeight = event.nativeEvent.layout.height;
    setFit((state) => nextKeypadFit(state, { contentHeight }));
  }, []);
  const onKeypadLayout = useCallback((event: LayoutChangeEvent) => {
    const keypadHeight = event.nativeEvent.layout.height;
    setFit((state) => nextKeypadFit(state, { keypadHeight }));
  }, []);
  const onSpare = useCallback((spare: number) => {
    if (!measureContentRef.current) return;
    setFit((state) => nextKeypadFit(state, { spare }));
  }, []);
  return {
    compact: fit.compact,
    scrollRef: noBounceWhenFits,
    onViewportLayout,
    onContentLayout,
    onKeypadLayout,
    onSpare,
  };
}
