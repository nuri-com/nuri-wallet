import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View as RNView } from "react-native";
import { Button, ButtonText, View } from "@ds";
import BrandDisplayTitle from "./BrandDisplayTitle";
import { EventBus } from "../services/events/AppEventBusService";
import {
  type WebAuthnPrfRequestPayload,
  rejectPrfRequest,
  resolvePrfRequest,
} from "../services/auth/WebAuthnPrfService";
import { offerPasskeyRequestToReview } from "../services/auth/reviewConsent";
import WalletLockIllustration from "../assets/illustrations/wallet-lock.svg";
import FullscreenLayer from "./FullscreenLayer";
import PasskeyWebAuthnPrfView, {
  type PasskeyWebAuthnPrfAssertionResult,
  type PasskeyWebAuthnPrfCreateResult,
} from "./PasskeyWebAuthnPrfView";

/**
 * Global, always-mounted host for `WebAuthnPrfService`. Listens for
 * "webauthn:prfRequest" and presents a fullscreen confirm screen (same scaffold
 * as the payment-received / unlock screen) whose action button lives INSIDE the
 * WebView. The in-page tap is what gives WKWebView both the document focus and
 * the user activation `navigator.credentials` requires — a hidden/auto WebView
 * can't (it fails with "document is not focused").
 */
export default function WebAuthnPrfOverlay() {
  const [active, setActive] = useState<WebAuthnPrfRequestPayload | null>(null);
  // Mirror state in a ref so the EventBus listener (subscribed once) reads the
  // latest active request without re-subscribing on every change.
  const activeRef = useRef<WebAuthnPrfRequestPayload | null>(null);

  const setActiveRequest = useCallback((next: WebAuthnPrfRequestPayload | null) => {
    activeRef.current = next;
    setActive(next);
  }, []);

  useEffect(() => {
    const unsubscribe = EventBus.on<WebAuthnPrfRequestPayload>("webauthn:prfRequest", (payload) => {
      if (!payload) return;
      // A review that prepared this payment shows the ceremony over its own
      // button: its tap is the confirmation, so no second screen.
      if (!activeRef.current && offerPasskeyRequestToReview(payload)) return;
      // WebAuthnPrfService serializes ceremonies and only emits the active one.
      // Keep this guard fail-closed if a future caller bypasses that boundary.
      if (activeRef.current) {
        rejectPrfRequest(payload.id, "webauthn_prf_overlay_protocol_overlap");
        return;
      }
      setActiveRequest(payload);
    });
    // Bridge timeout (WebAuthnPrfService) rejected a stuck ceremony — tear down the
    // overlay if it's still showing that request.
    const unsubscribeCancel = EventBus.on<{ id: string }>("webauthn:prfCancel", (payload) => {
      if (payload && activeRef.current?.id === payload.id) {
        setActiveRequest(null);
      }
    });
    return () => {
      unsubscribe();
      unsubscribeCancel();
    };
  }, [setActiveRequest]);

  // Each handler takes the id of the request its view was rendered for, so a
  // late result from a timed-out view can never complete the next request.
  const handleCreateResult = useCallback(
    (id: string, result: PasskeyWebAuthnPrfCreateResult) => {
      const request = activeRef.current;
      if (!request || request.id !== id) return;
      setActiveRequest(null);
      resolvePrfRequest(request.id, result);
    },
    [setActiveRequest],
  );

  const handleAssertionResult = useCallback(
    (id: string, result: PasskeyWebAuthnPrfAssertionResult) => {
      const request = activeRef.current;
      if (!request || request.id !== id) return;
      setActiveRequest(null);
      resolvePrfRequest(request.id, result);
    },
    [setActiveRequest],
  );

  const handleError = useCallback(
    (id: string, message: string) => {
      const request = activeRef.current;
      if (!request || request.id !== id) return;
      setActiveRequest(null);
      rejectPrfRequest(request.id, message);
    },
    [setActiveRequest],
  );

  // Rendered as a layer in the shared app-root overlay. Because it registers
  // after any open layer or DS sheet (the send/unlock/swap screens), it stacks
  // above them — the WebView reports cancel/errors via onError, which dismisses
  // the layer.
  return (
    <FullscreenLayer
      visible={!!active}
      onRequestClose={() => {
        if (activeRef.current) handleError(activeRef.current.id, "webauthn_prf_overlay_cancelled");
      }}
      footer={
        active ? (
          // The DS Button is always visible, so the screen never renders
          // without its button while the WebView loads. The transparent overlay
          // WebView sits on top to take the tap: WKWebView needs the in-page
          // user activation for navigator.credentials.
          <RNView>
            <Button size="lg" variant="solid" accent="lilac" onPress={() => {}}>
              <ButtonText>{active.buttonLabel}</ButtonText>
            </Button>
            <RNView style={StyleSheet.absoluteFill}>
              <PasskeyWebAuthnPrfView
                key={active.id}
                overlay
                mode={active.mode}
                buttonLabel={active.buttonLabel}
                challengeB64u={active.challengeB64u}
                credIdB64u={active.credIdB64u}
                rpId={active.rpId}
                prfSalt={active.prfSalt}
                requestPrf={active.requestPrf}
                label={active.label}
                onCreateResult={(result) => handleCreateResult(active.id, result)}
                onAssertionResult={(result) => handleAssertionResult(active.id, result)}
                onError={(message) => handleError(active.id, message)}
              />
            </RNView>
          </RNView>
        ) : null
      }
    >
      {active ? (
        <>
          <View direction="column" align="center" paddingTop="lg">
            <BrandDisplayTitle>{active.title}</BrandDisplayTitle>
          </View>
          <View direction="column" align="center" justify="center" fill="grow">
            <WalletLockIllustration width={240} height={240} />
          </View>
        </>
      ) : null}
    </FullscreenLayer>
  );
}
