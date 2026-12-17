// #2182: the support WhatsApp chat opens with an editable draft that names the
// signed-in user, so support knows who is writing. Only the greeting and the
// @username go in; with no username known the draft is neutral. WhatsApp only
// prefills it: the user still reviews and sends.
import { SUPPORT_WHATSAPP_URL } from "../../config/endpoints";
import { authStateManager } from "../../services/auth/AuthStateService";
import { t } from "../i18n";
import { toNuriUsername } from "../pay/nuriUsername";

const K = "screen.SupportScreen";

/**
 * The username to name in the draft, read when support is tapped. App's handle
 * is only set at startup and on the claim and link paths; an ordinary sign-in
 * learns the username later, when the login bootstrap stores it on the
 * signed-in account. Reading that account state at tap time picks it up without
 * a restart, and logout clears it, so another account's name never shows.
 *
 * `sessionActive` is App's own "a wallet is open" state. The store's flag only
 * says a wallet is stored: a refused restore returns to the welcome screen and
 * keeps the stored wallet, and its name must not end up in that draft.
 */
export function supportUsername(
  signedInHandle: string | null | undefined,
  sessionActive: boolean,
): string | null {
  if (!sessionActive) return null;
  if (signedInHandle) return signedInHandle;
  const state = authStateManager.getState();
  return state.isSignedIn ? (state.walletUsername ?? null) : null;
}

export function supportWhatsAppUrl(username: string | null | undefined): string {
  const name = username ? toNuriUsername(username) : null;
  const text = name
    ? t(`${K}.whatsappDraft`, { handle: `@${name}` })
    : t(`${K}.whatsappDraftNeutral`);
  return `${SUPPORT_WHATSAPP_URL}?text=${encodeURIComponent(text)}`;
}
