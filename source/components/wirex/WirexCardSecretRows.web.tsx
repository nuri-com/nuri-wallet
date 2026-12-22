// components/wirex/WirexCardSecretRows.web.tsx
// Web build of WirexCardSecretRows: Wirex's reveal iframe (#2070). The frame
// fetches card number, expiry and CVV from Wirex and draws them on its own
// origin; this page only mounts it and hears its status. Copy and the CVV
// show/hide toggle run inside the frame.
//
// The step-up is a passkey ceremony, and a browser only allows that from a
// user gesture (#1448): started from an effect it rejects with NotAllowedError.
// So it is started from a tap, never from here: the tap that opened the sheet
// (startCardRevealFromTap) or, when the sheet opened any other way or the
// user closed the passkey sheet, the "Show card details" button below.
import { useEffect, useRef, useState } from "react";
import { Button, ButtonText, useNuriTheme, View } from "@ds";
import { createCardReveal, type PciRevealElement } from "@wirexapp/card-reveal-web";
import { IS_MAINNET, WIREX_PCI_CLIENT_ID } from "../../config/network";
import { t } from "../../lib/i18n";
import { isCardRevealCancel, isCardSdkNeedsTap, safeCardSdkCode } from "../../lib/wirex/cardSdk";
import { wirexService } from "../../services/wirex/WirexService";
import WirexSecretCard from "./WirexSecretCard";
import type { WirexCardSecretField, WirexCardSecretRowsProps } from "./WirexCardSecretRows";

const WEB_FIELD = { pan: "number", expiry: "expiry", cvv: "cvv" } as const;

/**
 * Call from the press handler that opens the card sheet: the passkey
 * ceremony starts inside the user's gesture and the sheet's frame picks its
 * result up (wirexService.cardSdk.takePrepared).
 */
export function startCardRevealFromTap(): void {
  wirexService.cardSdk.prepare();
}

export default function WirexCardSecretRows(props: WirexCardSecretRowsProps) {
  // Waiting for the user's tap: nothing was started from a tap, or the user
  // closed the passkey sheet (not a failure, never reported).
  const [needsTap, setNeedsTap] = useState(false);
  // Each press mints afresh, so each press gets a fresh frame.
  const [round, setRound] = useState(0);
  return (
    <WirexSecretCard>
      {needsTap ? (
        <View direction="column" align="stretch">
          <Button
            size="sm"
            variant="soft"
            accent="neutral"
            onPress={() => {
              // Inside the press handler: the passkey ceremony gets the gesture.
              wirexService.cardSdk.prepare();
              setNeedsTap(false);
              setRound((n) => n + 1);
            }}
            accessibilityLabel={t("screen.WirexCard.showCardDetails")}
          >
            <ButtonText>{t("screen.WirexCard.showCardDetails")}</ButtonText>
          </Button>
        </View>
      ) : (
        <RevealFrame key={round} {...props} onNeedsTap={() => setNeedsTap(true)} />
      )}
    </WirexSecretCard>
  );
}

// Inside the card, so the theme read here is the card surface's.
function RevealFrame({
  cardId,
  fields,
  onFailed,
  onNeedsTap,
}: WirexCardSecretRowsProps & { onNeedsTap: () => void }) {
  const theme = useNuriTheme();
  const container = useRef<HTMLDivElement | null>(null);
  const onFailedRef = useRef(onFailed);
  onFailedRef.current = onFailed;
  const onNeedsTapRef = useRef(onNeedsTap);
  onNeedsTapRef.current = onNeedsTap;
  // Read once per mount: a theme flip must not re-sign for a new frame.
  const look = useRef({
    mode: theme.mode,
    text: theme.surface.soft.fg,
    label: theme.surface.soft.fgMuted ?? theme.surface.soft.fg,
    // The colour DS list rows give their trailing copy icon.
    icon: theme.surface.subtle.fg,
  });
  const fieldsKey = fields.join(",");

  useEffect(() => {
    let cancelled = false;
    let element: PciRevealElement | null = null;
    const wanted = fieldsKey.split(",") as WirexCardSecretField[];
    void (async () => {
      try {
        if (!WIREX_PCI_CLIENT_ID)
          throw Object.assign(new Error("no_client_id"), { code: "no_client_id" });
        const prepared = wirexService.cardSdk.takePrepared();
        if (!prepared) {
          if (!cancelled) onNeedsTapRef.current();
          return;
        }
        const actionToken = await prepared;
        if (cancelled || !container.current) return;
        element = createCardReveal(
          { environment: IS_MAINNET ? "prod" : "uat", clientId: WIREX_PCI_CLIENT_ID },
          {
            cardId,
            actionToken,
            fetchDetails: true,
            fetchCvv: wanted.includes("cvv"),
            fields: wanted.map((f) => WEB_FIELD[f]),
            auth: {
              getBearerToken: () => wirexService.cardSdk.getAccessToken(),
              userWallet: wirexService.cardSdk.wallet() ?? undefined,
            },
            appearance: {
              theme: look.current.mode,
              variables: {
                colorText: look.current.text,
                colorLabel: look.current.label,
                colorFocus: look.current.text,
                colorCopyIcon: look.current.icon,
                colorBackground: "transparent",
                colorBorder: "transparent",
              },
            },
            strings: {
              cardNumberLabel: t("screen.CardScreen.overlayCardNumberLabel"),
              expiryLabel: t("screen.CardScreen.overlayExpiryLabel"),
              cvvLabel: t("screen.CardScreen.overlayCvvLabel"),
              copy: t("common.copy"),
              copied: t("common.copied"),
            },
            masked: { cvv: true },
            maskToggleByField: { cvv: "button" },
            // errorMessage is Wirex text: never forwarded, the status is enough.
            onStateChange: ({ status }) => {
              if (status === "error" && !cancelled)
                onFailedRef.current("card_sdk_reveal_web:error");
            },
          },
        );
        await element.mount(container.current);
      } catch (error) {
        if (cancelled) return;
        // NotAllowedError: the user closed the passkey sheet (or the browser
        // refused a ceremony without a gesture). Offer the button again.
        if (isCardRevealCancel(error) || isCardSdkNeedsTap(error)) {
          onNeedsTapRef.current();
          return;
        }
        const code = (error as { code?: unknown } | null)?.code;
        onFailedRef.current(
          `card_sdk_reveal_web:setup:${safeCardSdkCode(typeof code === "string" ? code : (error as Error | null)?.name)}`,
        );
      }
    })();
    return () => {
      cancelled = true;
      element?.destroy();
      wirexService.cardSdk.clear();
    };
  }, [cardId, fieldsKey]);

  return <div ref={container} />;
}
