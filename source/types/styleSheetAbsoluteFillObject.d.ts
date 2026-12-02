// React Native 0.86 removed StyleSheet.absoluteFillObject; the vendored design
// system still reads it, and lib/polyfills/styleSheetAbsoluteFillObject.ts
// restores it at startup. This keeps its type until ds/nuri moves off it.
import "react-native";

declare module "react-native" {
  namespace StyleSheet {
    const absoluteFillObject: typeof StyleSheet.absoluteFill;
  }
}
