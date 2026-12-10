// @screen lock.biometric
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ButtonIcon, ButtonText, Text, View } from "@ds";
import AccessibilityHidden from "./AccessibilityHidden";
import FullscreenLayer from "./FullscreenLayer";
import PasskeyWebAuthnPrfView from "./PasskeyWebAuthnPrfView";
import { zeroize } from "../lib/crypto";
import HeroCard from "./HeroCard";
import { contactAvatar } from "../lib/addressBook/petAvatar";
import { t } from "../lib/i18n";
import { usesWebViewPasskeyBridge } from "../services/auth/PasskeyNativeModuleService";
import {
  walletAccessController,
  type WalletAccessResult,
  type WalletAccessSource,
} from "../services/auth/WalletAccessController";
import {
  inlineWalletPasskeyRequest,
  type WalletPasskeyPrfCeremony,
  webViewPrfCeremony,
} from "../services/auth/WalletKeyRecoveryService";

// Backstop for an inline passkey ceremony that never reports back. The page's
// own WebAuthn call times out at 60s; this matches WebAuthnPrfService's 90s
// ceiling for the global overlay.
export const INLINE_PASSKEY_DEADLINE_MS = 90_000;

// PasskeyWebAuthnPrfView reports refused input as
// `error:<mode>:input_validation:<reason>` from an effect on mount.
export function isInlineInputRefusal(message: string): boolean {
  return message.startsWith("error:") && message.includes(":input_validation:");
}

// This screen unlocks — and when the unlock cannot succeed, gets the user past
// it without destroying anything. It used to carry a Delete wallet button with a
// 21-second countdown that ran a factory reset: a destructive action one tap away
// from a user who is already locked out and pressing things. Deleting a wallet is
// not a lock-screen concern, so the dead ends are handled by rebuilding the
// unlock entry from the passkey, and by support when even that is impossible.
type Props = {
  visible: boolean;
  /**
   * Runs instead of the wallet unlock when the button is tapped. Coin renewal
   * uses it so users see the lock screen they know; the caller decides what
   * happens next (it closes the screen on every outcome, so nobody is stuck).
   * Never auto-started: a passkey prompt needs the user's tap.
   */
  onAccess?: () => Promise<void>;
  /** Whose wallet this is: their avatar and @username, when there is one. */
  username?: string | null;
};

/**
 * Every outcome that leaves the user here says what happened and leaves the
 * button tappable. Nothing here is a dead end: the entry is untouched in all of
 * them, so another attempt is always the right offer.
 */
function hintFor(result: WalletAccessResult): string | null {
  switch (result.status) {
    case "cancelled":
      return t("screen.BiometricLockModal.retryAfterCancel");
    case "timeout":
      return t("screen.BiometricLockModal.retryAfterTimeout");
    case "recovery_required":
      return t("screen.BiometricLockModal.passkeyRecoveryHint");
    case "wrong_wallet":
      return t("screen.BiometricLockModal.wrongWalletHint");
    case "failed":
      return t("screen.BiometricLockModal.retryAfterFailure");
    default:
      return null;
  }
}

export default function BiometricLockModal({ visible, onAccess, username = null }: Props) {
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [lastStatus, setLastStatus] = useState<WalletAccessResult["status"] | null>(null);
  const autoAccessAttemptedRef = useRef(false);
  const attemptRef = useRef(0);
  // One arming of the inline passkey WebView (#2030): its own id and challenge.
  // A result is accepted only from the current arming, and accepting it spends
  // the arming, so a late or repeated callback from an older view does nothing.
  const armingRef = useRef(0);
  const [inline, setInline] = useState(() => ({ id: 0, ...inlineWalletPasskeyRequest() }));
  // Started when the user taps inside the inline WebView. A ceremony that never
  // reports back (sheet stuck, WebView hung) would otherwise leave the page's
  // own button busy over ours with no way to retry; the controller's deadline
  // only starts once a result arrives.
  const inlineWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The inline view refuses bad input (e.g. a malformed stored credential
  // hint) on mount, without any tap. Every re-arm would mount it again and
  // refuse again, so such a refusal stops inline arming until the screen is
  // hidden; the button then takes the regular passkey path, one tap per try.
  const [inlineRefused, setInlineRefused] = useState(false);

  const clearInlineWatchdog = useCallback(() => {
    if (inlineWatchdogRef.current) clearTimeout(inlineWatchdogRef.current);
    inlineWatchdogRef.current = null;
  }, []);

  const rearm = useCallback(() => {
    clearInlineWatchdog();
    armingRef.current += 1;
    setInline({ id: armingRef.current, ...inlineWalletPasskeyRequest() });
  }, [clearInlineWatchdog]);

  // No answer from this arming in time: retire it (a late result is then
  // ignored), mount a fresh WebView and say it timed out. The recovery stays
  // owed, so the next tap goes straight to the passkey again.
  const handleInlineAttemptStart = useCallback(
    (armingId: number) => {
      if (armingId !== armingRef.current) return;
      clearInlineWatchdog();
      inlineWatchdogRef.current = setTimeout(() => {
        inlineWatchdogRef.current = null;
        if (armingId !== armingRef.current) return;
        rearm();
        setLastStatus("timeout");
        setHint(hintFor({ status: "timeout" }));
      }, INLINE_PASSKEY_DEADLINE_MS);
    },
    [clearInlineWatchdog, rearm],
  );

  // WebKit refused the tap only because the page had no focus: the view keeps
  // its button for another tap and no ceremony runs, so the deadline started
  // by that tap must not fire. The next real tap starts a new one.
  const handleInlineFocusRetry = useCallback(
    (armingId: number) => {
      if (armingId !== armingRef.current) return;
      clearInlineWatchdog();
    },
    [clearInlineWatchdog],
  );

  useEffect(() => clearInlineWatchdog, [clearInlineWatchdog]);

  const handleWalletAccess = useCallback(
    async (source: WalletAccessSource) => {
      if (onAccess) {
        setBusy(true);
        try {
          await onAccess();
        } finally {
          setBusy(false);
        }
        return;
      }
      // The controller is the single-ceremony guard. Mirror it rather than
      // dropping the tap: a return that changes nothing is a button that visibly
      // does nothing, which is exactly how a running ceremony used to look.
      if (walletAccessController.isBusy()) {
        setBusy(true);
        return;
      }
      const attempt = ++attemptRef.current;
      setBusy(true);
      setHint(null);
      const result = await walletAccessController.requestAccess(source);
      // A newer attempt already owns the screen — a late result from this one
      // must not overwrite what that attempt showed, least of all a success.
      if (attempt !== attemptRef.current) return;
      setBusy(false);
      setLastStatus(result.status);
      rearm();
      // "unlocked" dismisses this layer from App via the wallet-unlocked signal.
      setHint(hintFor(result));
    },
    [onAccess, rearm],
  );

  // The passkey ceremony already ran in the inline WebView; the controller
  // finishes it with the same guard and outcome handling as the tap path.
  const handleInlineCeremony = useCallback(
    async (armingId: number, ceremony: WalletPasskeyPrfCeremony) => {
      if (armingId !== armingRef.current) return;
      rearm();
      const attempt = ++attemptRef.current;
      setBusy(true);
      setHint(null);
      const result = await walletAccessController.completeInlineRecovery(ceremony);
      if (attempt !== attemptRef.current) return;
      setBusy(false);
      if (result.status === "in_flight") return;
      setLastStatus(result.status);
      setHint(hintFor(result));
    },
    [rearm],
  );

  useEffect(() => {
    if (!visible) {
      setBusy(false);
      setHint(null);
      setLastStatus(null);
      setInlineRefused(false);
      // Retire the current arming without a render: nothing from a view of a
      // hidden screen may complete anything. The next result re-arms.
      clearInlineWatchdog();
      armingRef.current += 1;
      autoAccessAttemptedRef.current = false;
      return;
    }

    if (onAccess || autoAccessAttemptedRef.current) return;
    autoAccessAttemptedRef.current = true;
    void handleWalletAccess("auto");
  }, [clearInlineWatchdog, handleWalletAccess, onAccess, visible]);

  // iOS runs passkey ceremonies in a WebView that needs a tap inside it. When
  // the next tap is a passkey recovery, this screen hosts that WebView over its
  // own button, so the tap opens the system sheet directly instead of a second
  // "Confirm with passkey" screen (#2030). Android's native module and the web
  // already present the sheet from the tap; renewal (`onAccess`) has its own path.
  const inlinePasskeyArmed =
    visible &&
    !onAccess &&
    !busy &&
    !inlineRefused &&
    usesWebViewPasskeyBridge() &&
    // Any settled attempt (not the first render) whose controller still owes a
    // passkey recovery: recovery_required, a cancelled sheet, or a retry after
    // wrong_wallet / failed all go straight to the passkey on the next tap.
    lastStatus !== null &&
    lastStatus !== "unlocked" &&
    walletAccessController.isRecoveryRequired();

  return (
    <FullscreenLayer
      visible={visible}
      stackTop
      footer={
        <View>
          {/* While the inline WebView is armed its in-page button is the real
              control; hide the covered DS button from VoiceOver so it does not
              offer a second "Access wallet" that opens the separate passkey screen. */}
          <AccessibilityHidden hidden={inlinePasskeyArmed}>
            <Button
              size="lg"
              variant="solid"
              accent="lilac"
              disabled={busy}
              onPress={() => void handleWalletAccess("button")}
              accessibilityLabel={t("screen.SecureKeyStorage.accessWalletTitle")}
            >
              {/* Working: the bare pending circle, as on the send review. */}
              {busy ? (
                <ButtonIcon name="spinner" />
              ) : (
                <ButtonText>{t("screen.SecureKeyStorage.accessWalletTitle")}</ButtonText>
              )}
            </Button>
          </AccessibilityHidden>
          {inlinePasskeyArmed ? (
            // Transparent WebView on top of the DS button, as in
            // WebAuthnPrfOverlay: the in-page tap gives WKWebView the focus and
            // user activation navigator.credentials requires. `overlay` makes
            // the view itself fill this DS View, so no extra layout wrapper.
            <PasskeyWebAuthnPrfView
              key={inline.id}
              overlay
              mode="assertion"
              onAttemptStart={() => handleInlineAttemptStart(inline.id)}
              onFocusRetry={() => handleInlineFocusRetry(inline.id)}
              buttonLabel={t("screen.SecureKeyStorage.accessWalletTitle")}
              rpId={inline.rpId}
              prfSalt={inline.prfSalt}
              credIdB64u={inline.credIdB64u}
              challengeB64u={inline.challengeB64u}
              requestPrf
              onAssertionResult={(result) => {
                const ceremony = webViewPrfCeremony({ prfB64u: result.prfB64u });
                // Only the base64url copy is used here. The view keeps the
                // decoded PRF buffer in its own ref and the rearm unmounts it,
                // so wipe that buffer now instead of leaving key material to GC.
                if (result.prf) zeroize(result.prf);
                void handleInlineCeremony(inline.id, ceremony);
              }}
              onLoadFailure={() => {
                // The page failed to load or its process died: it can never
                // report attempt_start, so the watchdog would never run and
                // this transparent view would swallow every tap. Retire it
                // like an input refusal; the DS button underneath then runs
                // the regular recovery path until the screen is hidden.
                if (inline.id !== armingRef.current) return;
                clearInlineWatchdog();
                setInlineRefused(true);
              }}
              onError={(message) => {
                if (isInlineInputRefusal(message)) {
                  // Not a ceremony result: nothing ran and no tap happened.
                  // Do not complete or re-arm, or the next mount refuses again.
                  if (inline.id !== armingRef.current) return;
                  clearInlineWatchdog();
                  setInlineRefused(true);
                  return;
                }
                void handleInlineCeremony(inline.id, webViewPrfCeremony({ error: message }));
              }}
            />
          ) : null}
        </View>
      }
    >
      {/* Centred: a screen you cannot leave (Lennard, 24 Nov 2026). The card
          says whose wallet opens; no username, no card (the avatar is made
          from it). */}
      <Text size="xl" emphasis align="center">
        {t("screen.BiometricLockModal.headline")}
      </Text>
      {username ? (
        <HeroCard
          image={contactAvatar({ label: username, nuriUsername: username }, "hero")}
          title={`@${username}`}
        />
      ) : null}

      {hint ? (
        <Text size="md" muted align="center">
          {hint}
        </Text>
      ) : null}
    </FullscreenLayer>
  );
}
