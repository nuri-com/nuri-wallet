// iPhone: the passkey runs in a WebView that needs its own in-page tap. A
// review that prepared its payment lays that WebView, transparent, exactly
// over its one button (operation.html 12), so the tap that reads as "Send" is
// the tap that opens the passkey: no second screen.
//
// Place it as the button's sibling inside a wrapper the size of the button.
import { useEffect } from "react";
import { View as RNView } from "react-native";
import {
  reviewConsentExpiredError,
  type ReviewConsent,
  type ReviewConsentState,
} from "../../services/auth/reviewConsent";
import { rejectPrfRequest, resolvePrfRequest } from "../../services/auth/WebAuthnPrfService";
import { EventBus } from "../../services/events/AppEventBusService";
import PasskeyWebAuthnPrfView from "../PasskeyWebAuthnPrfView";

export default function ReviewPasskeyOverlay({
  consent,
  state,
  label,
}: {
  consent: ReviewConsent | null;
  state: ReviewConsentState | null;
  /** The button's own label (read by assistive tech on the in-page button). */
  label: string;
}) {
  const request = state?.inlineRequest ?? null;
  const requestId = request?.id ?? null;
  // A ceremony that timed out under the button: the preparation is stale.
  useEffect(() => {
    if (!requestId) return;
    return EventBus.on<{ id: string }>("webauthn:prfCancel", (payload) => {
      if (payload?.id === requestId) consent?.expire();
    });
  }, [requestId, consent]);
  if (!request || !consent) return null;
  const answered = (result: Parameters<typeof resolvePrfRequest>[1]) => {
    // Refused: the prepared payment went stale (its quote expired while the
    // review was read). The tap signs nothing, so the ceremony is not
    // answered and the review asks for a new confirmation.
    if (!consent.confirmedInline()) {
      rejectPrfRequest(request.id, reviewConsentExpiredError());
      return;
    }
    resolvePrfRequest(request.id, result);
  };
  return (
    <RNView style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}>
      <PasskeyWebAuthnPrfView
        key={request.id}
        overlay
        mode={request.mode}
        buttonLabel={label}
        challengeB64u={request.challengeB64u}
        credIdB64u={request.credIdB64u}
        rpId={request.rpId}
        prfSalt={request.prfSalt}
        requestPrf={request.requestPrf}
        label={request.label}
        onCreateResult={answered}
        onAssertionResult={answered}
        // Dismissed or failed: nothing was signed; the review prepares anew.
        onError={(message) => rejectPrfRequest(request.id, message)}
      />
    </RNView>
  );
}
