import type { ReactNode } from "react";
import { View as RNView } from "react-native";

type Props = {
  /** When true, the children stay visible but leave the accessibility tree. */
  hidden: boolean;
  children: ReactNode;
};

// Structural: @ds has no prop that removes a subtree from the accessibility
// tree. Used where a transparent WebView overlay carries the real control
// and the native control underneath is only its visual (as in QrUploadButton),
// so screen readers announce one action, not two. No style: layout is the
// children's.
export default function AccessibilityHidden({ hidden, children }: Props) {
  return (
    <RNView
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      {children}
    </RNView>
  );
}
