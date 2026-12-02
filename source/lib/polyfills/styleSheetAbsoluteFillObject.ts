/**
 * `StyleSheet.absoluteFillObject` for React Native 0.86+, which removed it.
 *
 * The vendored design system (`ds/nuri`, built against React Native 0.81.5)
 * spreads it into its Modal, toast and overlay styles when those modules load.
 * Without it they lose their full-screen positioning. Installed from the app
 * entry before `App` loads; drop it once `ds/nuri` ships for React Native 0.86+.
 */
import { StyleSheet } from "react-native";

type LegacyStyleSheet = typeof StyleSheet & {
  absoluteFillObject?: typeof StyleSheet.absoluteFill;
};

export function installStyleSheetAbsoluteFillObject(): void {
  const sheet = StyleSheet as LegacyStyleSheet;
  if (sheet.absoluteFillObject) return;
  sheet.absoluteFillObject = StyleSheet.absoluteFill;
}

installStyleSheetAbsoluteFillObject();
