// @screen auth.login
import { AppState, Image, Linking, Platform, StyleSheet, View } from "react-native";
import {
  Button,
  ButtonText,
  Header,
  IconButton,
  NuriScope,
  Pressable,
  Screen,
  Text,
  Topbar,
  TopbarTrailing,
  useNuriTheme,
  View as DsView,
} from "@ds";
import { useCallback, useEffect, useState } from "react";
import AppFooter from "./AppFooter";
import { isWalletKeyBiometryUsable } from "../lib/secureKeyStorage";
import { tintPage } from "../lib/web/pageTint";
import BrandDisplayTitle from "./BrandDisplayTitle";
import { SUPPORT_WHATSAPP_URL } from "../config/endpoints";
import { t } from "../lib/i18n";
import PasskeyLoginScreenNative from "./PasskeyLoginScreenNative";
import PasskeyLoginScreenWebView from "./PasskeyLoginScreenWebView";
import { isNativePasskeyLoginAvailable } from "../services/auth/PasskeyNativeModuleService";

export type PasskeyLoginScreenProps = {
  visible: boolean;
  footerMessage?: string | null;
  resetSignal?: number;
  /** Bumped by parent to auto-open the Continue modal on mount IF the active
   * credId hint is meaningful (exists AND not a known-stale legacy credId).
   * Never auto-triggers the iOS picker (= instant Face ID prompt, too
   * aggressive for an on-mount action). */
  autoOpenRestoreSignal?: number;
  /** Public @username link whose server-owned credential must be selected. */
  targetedUsername?: string | null;
  onPayloadReady: (payload: {
    prf: Uint8Array;
    isNew: boolean;
    credIdB64u?: string;
    credPubkeyB64u?: string;
    /** Present only when an available username flow created this passkey. */
    claimUsername?: string;
    /** Server challenge assertion produced by the same ceremony as the PRF. */
    claimAuth?: {
      token: string;
      clientDataB64u: string;
      authDataB64u: string;
      sigB64u: string;
    };
  }) => void;
  onError: (error: string) => void;
  onAttemptStart?: () => void;
  onDismiss?: () => void;
};

/**
 * iOS keeps wallet keys behind Face ID / Touch ID only (#1342). When that is
 * off, not enrolled or not allowed for Nuri, every create or restore would end
 * in Apple's raw keychain error after the passkey was already used (and a
 * "create" retry would make yet another passkey). So the check runs before
 * any ceremony: while it fails the landing offers Settings and a re-check
 * instead of the passkey buttons. Re-checked whenever the app comes back to
 * the foreground (returning from Settings) and on every reset.
 */
function useWalletKeyBiometryGate(
  visible: boolean,
  resetSignal: number | undefined,
): { state: "checking" | "usable" | "unusable"; recheck: () => void } {
  const gated = Platform.OS === "ios";
  const [state, setState] = useState<"checking" | "usable" | "unusable">(
    gated ? "checking" : "usable",
  );
  const recheck = useCallback(() => {
    if (!gated) return;
    void isWalletKeyBiometryUsable().then((usable) => setState(usable ? "usable" : "unusable"));
  }, [gated]);
  useEffect(() => {
    if (!visible) return;
    // resetSignal: App resets the landing after a failed attempt; check again.
    void resetSignal;
    recheck();
  }, [visible, resetSignal, recheck]);
  useEffect(() => {
    if (!gated || !visible) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") recheck();
    });
    return () => sub.remove();
  }, [gated, visible, recheck]);
  return { state, recheck };
}

function BiometryRequiredFooter({ onRecheck }: { onRecheck: () => void }) {
  return (
    <>
      <DsView fill="grow" />
      <AppFooter>
        <Button
          size="lg"
          variant="solid"
          accent="neutral"
          onPress={() => void Linking.openSettings()}
          accessibilityLabel={t("screen.PasskeyLoginScreen.openSettings")}
        >
          <ButtonText>{t("screen.PasskeyLoginScreen.openSettings")}</ButtonText>
        </Button>
        <Pressable
          onPress={onRecheck}
          paddingY="sm"
          direction="row"
          justify="center"
          accessibilityLabel={t("common.tryAgain")}
        >
          <Text size="md" emphasis align="center">
            {t("common.tryAgain")}
          </Text>
        </Pressable>
        <Text size="sm" align="center">
          {t("screen.App.biometricSettingsMessage")}
        </Text>
      </AppFooter>
    </>
  );
}

// The brand landing scopes lilac so the image-load fallback color is the DS
// lilac solid token (the image itself is the brand background).
export default function PasskeyLoginScreen(props: PasskeyLoginScreenProps) {
  return (
    <NuriScope accent="lilac">
      <PasskeyLoginScreenContent {...props} />
    </NuriScope>
  );
}

function PasskeyLoginScreenContent({
  visible,
  footerMessage,
  resetSignal,
  autoOpenRestoreSignal,
  targetedUsername,
  onPayloadReady,
  onError,
  onAttemptStart,
  onDismiss,
}: PasskeyLoginScreenProps) {
  const theme = useNuriTheme();
  const tint = theme.surface.solid.bg;
  const biometry = useWalletKeyBiometryGate(visible, resetSignal);

  // The browser's status-bar strip and toolbar take the page color: lilac
  // while the landing shows, the canvas again once it goes.
  useEffect(() => {
    if (!visible || Platform.OS !== "web" || !tint) return;
    return tintPage(typeof document === "undefined" ? undefined : (document as never), tint);
  }, [visible, tint]);

  if (!visible) {
    return null;
  }

  // Web runs WebAuthn directly in the top-level page
  // (PasskeyNativeModuleService.web.ts). Android routes through the compiled-in
  // native PasskeyModule: the shipped binaries lack the WebView WebAuthn opt-in
  // (#868), so the in-WebView path reports "not supported" there — the native
  // path is the proven v0.86 production ceremony and ships OTA. iOS keeps the
  // in-WebView screen.
  const Content =
    Platform.OS === "web" || isNativePasskeyLoginAvailable()
      ? PasskeyLoginScreenNative
      : PasskeyLoginScreenWebView;

  return (
    <View style={[styles.container, { backgroundColor: theme.surface.solid.bg }]}>
      <Image
        source={require("../assets/nuri-background-v9.webp")}
        style={styles.backgroundImage}
        resizeMode="cover"
      />
      {/* The landing is a normal DS page: the support button sits in the
          header row where every screen has it, the headline below it, and the
          actions in the shared AppFooter (rendered by the content below). */}
      <Screen>
        <Header safeAreaTop>
          {/* The same top bar as every page: the button sits in the bar's
              own height, never against the top edge. */}
          <Topbar surface="transparent" layout="centered">
            <TopbarTrailing>
              {/* Before sign-in, support is our WhatsApp. */}
              {!targetedUsername ? (
                <IconButton
                  icon="headphones"
                  variant="soft"
                  accessibilityLabel={t("screen.ScreenHeader.supportAccessibilityLabel")}
                  onPress={() => Linking.openURL(SUPPORT_WHATSAPP_URL)}
                />
              ) : null}
            </TopbarTrailing>
          </Topbar>
        </Header>
        <DsView direction="column" align="center" paddingX="lg">
          <BrandDisplayTitle>{t("screen.PasskeyLoginScreen.headline")}</BrandDisplayTitle>
        </DsView>

        {biometry.state === "unusable" ? (
          <BiometryRequiredFooter onRecheck={biometry.recheck} />
        ) : biometry.state === "checking" ? (
          // A few milliseconds on iOS: no passkey button before the check.
          <DsView fill="grow" />
        ) : (
          <Content
            footerMessage={footerMessage}
            resetSignal={resetSignal}
            autoOpenRestoreSignal={autoOpenRestoreSignal}
            targetedUsername={targetedUsername}
            onPayloadReady={onPayloadReady}
            onError={onError}
            onAttemptStart={onAttemptStart}
            onDismiss={onDismiss}
          />
        )}
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
  },
  backgroundImage: {
    ...StyleSheet.absoluteFill,
    width: "100%",
    height: "100%",
  },
});
