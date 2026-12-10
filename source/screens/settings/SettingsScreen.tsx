// @screen app.settings
// Settings: the DS profile page (rn/v0.1.0-alpha.15, playground pages/profile.html),
// built 1:1 from it. Opened from the home's bottom-right button; every row is a
// thin caller of a capability that already exists. While the account is not
// verified and a tap can move verification forward, the Bank and Cards card takes
// the place of the first hairline (the design's second board); once verified the
// handle carries the check badge (its first board).
//
// Rendered as its own Layer so the home stays mounted behind it, like the
// asset screen. Pickers are ChoiceSheets stacked above it.
import * as React from "react";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import {
  Dock,
  Header,
  IconButton,
  List,
  ListAction,
  ListActionText,
  ListActionTextMuted,
  ListActionTrailIcon,
  ListSeparator,
  ListSwitch,
  ListSwitchText,
  NuriIcon,
  Screen,
  Scroll,
  Separator,
  Text,
  Topbar,
  TopbarTrailing,
  View,
} from "@ds";
import BankCardsCard from "../../components/BankCardsCard";
import ChoiceSheet from "../../components/ChoiceSheet";
import PayLinkCreateSheet from "../../components/PayLinkCreateSheet";
import { Layer } from "../../components/LayerHost";
import { PAY_LINK_ORIGIN } from "../../config/endpoints";
import { copyToClipboard } from "../../lib/copyToClipboard";
import {
  DISPLAY_CURRENCIES,
  type DisplayCurrency,
  homeCurrencyService,
} from "../../lib/currency/HomeCurrencyService";
import { balanceUnitService, useBalanceInBitcoin } from "../../lib/currency/balanceUnit";
import { useHomeCurrency } from "../../lib/currency/useHomeCurrency";
import { BTC_LOGO } from "../../lib/railMarks";
import { useHeldCurrency } from "../../lib/currency/useHeldCurrency";
import { type AppLocale, SUPPORTED_LOCALES, t } from "../../lib/i18n";
import { LANGUAGE_OPTIONS } from "../../lib/i18n/languages";
import { useAppLocale } from "../../lib/i18n/useAppLocale";
import { getAppVersion } from "../../lib/loadedAppVersion";
import { payLinkUrl } from "../../lib/pay/payLinkPath";
import { inviteLinkUrl } from "../../lib/referral/inviteLink";
import { setLanguagePreference } from "../../services/app/LanguagePreferenceService";
import { EventBus } from "../../services/events/AppEventBusService";
import {
  getActiveNotificationCategories,
  getNotificationPreferences,
  setNotificationCategory,
} from "../../services/notifications/NotificationRegistrationService";
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationPreferences,
} from "../../services/notifications/notificationPreferences";
import { getPermission } from "../../services/notifications/NotificationService";
import ArkadeExitScreen from "./ArkadeExitScreen";
import { type NavigationRow, navigationRows, type VerificationRowState } from "./settingsModel";
import { useInvitees } from "./useInvitees";

const K = "screen.Settings";

const CURRENCY_FLAGS: Record<DisplayCurrency, number> = {
  EUR: require("../../assets/flags/eur.png"),
  USD: require("../../assets/flags/usa.png"),
};

type Props = {
  visible: boolean;
  onClose: () => void;
  username: string | null;
  verification: { state: VerificationRowState; action: "start" | "resume" | null };
  onVerify: () => void;
  onOpenAddressBook: () => void;
  onOpenEsim: () => void;
  onOpenConnectedSites: () => void;
  /** Logs out right away. */
  onLogout: () => void;
  /**
   * Another cash currency picked: the home shows what the swap into it does
   * and switches once it went out (nothing changes until then).
   */
  onPickCashCurrency: (currency: DisplayCurrency) => void;
};

// What the notification rows show: the stored choice per category, which of
// them actually reach this device, whether the OS lets the app notify at all,
// and which category is being switched.
type NotificationsView = {
  preferences: NotificationPreferences;
  active: NotificationPreferences;
  blocked: boolean;
  busy: NotificationCategory | null;
} | null;

async function readNotificationsView(): Promise<NonNullable<NotificationsView>> {
  const [preferences, active, permission] = await Promise.all([
    getNotificationPreferences(),
    getActiveNotificationCategories(),
    getPermission(),
  ]);
  return { preferences, active, blocked: permission === "denied", busy: null };
}

// The row's On/Off. Blocked by the OS: the stored choice (nothing can reach the
// device either way, and the row above says why). Otherwise: whether it really
// reaches this device.
function categoryOn(view: NonNullable<NotificationsView>, category: NotificationCategory): boolean {
  return view.blocked ? view.preferences[category] : view.active[category];
}

const Heading: React.FC<{ title: string; hairline?: boolean }> = ({ title, hairline = true }) => (
  <>
    {hairline ? (
      <View paddingX="lg">
        <Separator ySpace="none" />
      </View>
    ) : null}
    <View paddingX="lg" paddingTop="xl">
      <Text size="lg" emphasis>
        {title}
      </Text>
    </View>
  </>
);

const SettingsScreen: React.FC<Props> = ({
  visible,
  onClose,
  username,
  verification,
  onVerify,
  onOpenAddressBook,
  onOpenEsim,
  onOpenConnectedSites,
  onLogout,
  onPickCashCurrency,
}) => {
  const locale = useAppLocale();
  const currency = useHomeCurrency();
  // Bitcoin sits in the display currency list but is its own flag: prices and
  // conversions keep the fiat currency picked last (balanceUnitStore.ts).
  const inBitcoin = useBalanceInBitcoin();
  const shownCurrency: DisplayCurrency | "BTC" = inBitcoin ? "BTC" : currency;
  const cashCurrency = useHeldCurrency();
  const [picker, setPicker] = useState<"language" | "currency" | "cash" | null>(null);
  const [creatingPayLink, setCreatingPayLink] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [notifications, setNotifications] = useState<NotificationsView>(null);
  const invitees = useInvitees(visible);

  // Read fresh on every open: the OS permission can change while away.
  useEffect(() => {
    if (!visible) {
      setPicker(null);
      setCreatingPayLink(false);
      setInviting(false);
      setExiting(false);
      return;
    }
    let cancelled = false;
    setNotifications(null);
    void readNotificationsView().then((view) => {
      if (!cancelled) setNotifications(view);
    });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const chooseCategory = useCallback(
    (category: NotificationCategory, enabled: boolean) => {
      if (!notifications || notifications.busy) return;
      // Nothing to do only when both the stored choice and what the row shows
      // already match. Switching on a row that is chosen but not reaching the
      // device retries turning it on; switching it off still stores the opt-out.
      if (
        enabled === categoryOn(notifications, category) &&
        enabled === notifications.preferences[category]
      ) {
        return;
      }
      setNotifications({ ...notifications, busy: category });
      void (async () => {
        await setNotificationCategory(category, enabled);
        setNotifications(await readNotificationsView());
      })();
    },
    [notifications],
  );

  const openSupport = useCallback(() => {
    try {
      EventBus.emit("support:open");
    } catch {}
  }, []);

  const origin =
    Platform.OS === "web" && typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : PAY_LINK_ORIGIN;
  const payLink = payLinkUrl(PAY_LINK_ORIGIN, username);
  const inviteLink = inviteLinkUrl(origin, username);
  const navigationPress: Record<NavigationRow, () => void> = {
    payLink: () => setCreatingPayLink(true),
    invite: () => setInviting(true),
    addressBook: onOpenAddressBook,
    support: openSupport,
  };
  const verified = verification.state === "verified";
  const showBankCards = verification.action !== null;

  return (
    <>
      <Layer visible={visible} onRequestClose={onClose}>
        {/* The Layer's host is transparent and the home stays mounted behind
              it: this canvas keeps the home from showing through. */}
        <View chrome="canvas" direction="column" align="stretch" fill="grow-shrink">
          <Screen>
            {/* The bar pins above the scroll and the content passes behind it;
                the Scroll's dock inset starts the handle at the bar's edge. */}
            <Dock edge="top">
              <Header safeAreaTop chrome="transparent" safeAreaChrome="canvas">
                <Topbar surface="transparent">
                  <TopbarTrailing>
                    <IconButton
                      icon="cross"
                      variant="soft"
                      accessibilityLabel={t("common.close")}
                      onPress={onClose}
                    />
                  </TopbarTrailing>
                </Topbar>
              </Header>
            </Dock>

            <Scroll safeAreaBottom insetTop="dock">
              <View
                direction="column"
                align="stretch"
                justify="start"
                gap="md"
                paddingBottom="xl"
                fill="grow"
              >
                {username ? (
                  <View direction="row" align="center" gap="sm" paddingX="lg" paddingTop="md">
                    <Text size="lg" emphasis>{`@${username}`}</Text>
                    {verified ? <NuriIcon name="check-circle" /> : null}
                  </View>
                ) : null}

                {/* Rows that are hidden leave no separator behind: the
                    separator sits between the rows that are actually shown. */}
                <List>
                  {navigationRows({
                    payLink: Boolean(payLink && username),
                    invite: Boolean(inviteLink),
                  }).map((row, index) => (
                    <React.Fragment key={row}>
                      {index > 0 ? <ListSeparator /> : null}
                      <ListAction
                        accessibilityLabel={t(`${K}.${row}`)}
                        onPress={navigationPress[row]}
                      >
                        <ListActionText>{t(`${K}.${row}`)}</ListActionText>
                        <ListActionTrailIcon name="chevron-right" />
                      </ListAction>
                    </React.Fragment>
                  ))}
                </List>

                {showBankCards ? (
                  // The activation card takes the hairline's place.
                  <View paddingX="lg" paddingTop="md">
                    <BankCardsCard
                      title={t(`${K}.bankCards`)}
                      body={t(`${K}.bankCardsBody`)}
                      action={t(`${K}.activate`)}
                      onPress={onVerify}
                    />
                  </View>
                ) : null}

                <Heading title={t(`${K}.notifications`)} hairline={!showBankCards} />
                <List>
                  {NOTIFICATION_CATEGORIES.map((category, index) => {
                    const on = notifications ? categoryOn(notifications, category) : false;
                    return (
                      <React.Fragment key={category}>
                        {index > 0 ? <ListSeparator /> : null}
                        <ListSwitch
                          accent="lilac"
                          checked={on}
                          onPress={() => chooseCategory(category, !on)}
                        >
                          <ListSwitchText>{t(`${K}.notify_${category}`)}</ListSwitchText>
                        </ListSwitch>
                      </React.Fragment>
                    );
                  })}
                </List>

                <Heading title={t(`${K}.settings`)} />
                <List>
                  <ListAction
                    accessibilityLabel={`${t(`${K}.language`)}, ${LANGUAGE_OPTIONS[locale].label}`}
                    onPress={() => setPicker("language")}
                  >
                    <ListActionText>{t(`${K}.language`)}</ListActionText>
                    <ListActionTextMuted>{LANGUAGE_OPTIONS[locale].label}</ListActionTextMuted>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                  <ListSeparator />
                  <ListAction
                    accessibilityLabel={`${t(`${K}.currency`)}, ${t(`${K}.currency_${shownCurrency}`)}`}
                    onPress={() => setPicker("currency")}
                  >
                    <ListActionText>{t(`${K}.currency`)}</ListActionText>
                    <ListActionTextMuted>{t(`${K}.currency_${shownCurrency}`)}</ListActionTextMuted>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                  <ListSeparator />
                  <ListAction
                    accessibilityLabel={`${t(`${K}.cashCurrency`)}, ${t(`${K}.currency_${cashCurrency}`)}`}
                    onPress={() => setPicker("cash")}
                  >
                    <ListActionText>{t(`${K}.cashCurrency`)}</ListActionText>
                    <ListActionTextMuted>{t(`${K}.currency_${cashCurrency}`)}</ListActionTextMuted>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                </List>

                <Heading title={t(`${K}.shop`)} />
                <List>
                  <ListAction accessibilityLabel={t(`${K}.esim`)} onPress={onOpenEsim}>
                    <ListActionText>{t(`${K}.esim`)}</ListActionText>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                </List>

                <Heading title={t(`${K}.account`)} />
                <List>
                  <ListAction
                    accessibilityLabel={t("screen.WalletConnect.sitesTitle")}
                    onPress={onOpenConnectedSites}
                  >
                    <ListActionText>{t("screen.WalletConnect.sitesTitle")}</ListActionText>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                  <ListSeparator />
                  <ListAction accessibilityLabel={t(`${K}.exit`)} onPress={() => setExiting(true)}>
                    <ListActionText>{t(`${K}.exit`)}</ListActionText>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                  <ListSeparator />
                  <ListAction accessibilityLabel={t(`${K}.logout`)} onPress={onLogout}>
                    <ListActionText>{t(`${K}.logout`)}</ListActionText>
                    <ListActionTrailIcon name="chevron-right" />
                  </ListAction>
                </List>

                <View paddingX="lg">
                  <Separator ySpace="none" />
                </View>
                <View paddingX="lg">
                  <Text size="sm" muted>
                    {t(`${K}.version`, { version: getAppVersion() })}
                  </Text>
                </View>
              </View>
            </Scroll>
          </Screen>
        </View>
      </Layer>

      <ArkadeExitScreen visible={visible && exiting} onClose={() => setExiting(false)} />
      {username ? (
        <PayLinkCreateSheet
          visible={visible && creatingPayLink}
          onClose={() => setCreatingPayLink(false)}
          origin={PAY_LINK_ORIGIN}
          username={username}
        />
      ) : null}
      {inviteLink ? (
        // Your invite link and everyone who joined through it. A person opens
        // the address book, where each of them is saved.
        <ChoiceSheet<string>
          visible={visible && inviting}
          onClose={() => setInviting(false)}
          mode="full"
          title={t(`${K}.invite`)}
          subtitle={inviteLink}
          items={invitees.map((row) => ({
            key: `user:${row.username}`,
            label: `@${row.username}`,
          }))}
          footerAction={{ key: "copy", label: t(`${K}.inviteCopy`), icon: "copy" }}
          onSelect={(key) => {
            if (key === "copy") {
              void copyToClipboard(inviteLink);
              return;
            }
            setInviting(false);
            onOpenAddressBook();
          }}
        />
      ) : null}
      <ChoiceSheet<AppLocale>
        visible={visible && picker === "language"}
        onClose={() => setPicker(null)}
        title={t(`${K}.language`)}
        items={SUPPORTED_LOCALES.map((code) => ({
          key: code,
          label: LANGUAGE_OPTIONS[code].label,
          image: LANGUAGE_OPTIONS[code].flag,
          ...(code === locale ? { sublabel: t(`${K}.selected`) } : {}),
        }))}
        onSelect={(code) => {
          setPicker(null);
          void setLanguagePreference(code);
        }}
      />

      <ChoiceSheet<DisplayCurrency | "BTC">
        visible={visible && picker === "currency"}
        onClose={() => setPicker(null)}
        title={t(`${K}.currency`)}
        subtitle={t(`${K}.currencySubtitle`)}
        items={[...DISPLAY_CURRENCIES, "BTC" as const].map((code) => ({
          key: code,
          label: t(`${K}.currency_${code}`),
          image: code === "BTC" ? BTC_LOGO : CURRENCY_FLAGS[code],
          ...(code === shownCurrency ? { sublabel: t(`${K}.selected`) } : {}),
        }))}
        onSelect={(code) => {
          setPicker(null);
          void balanceUnitService.setBitcoin(code === "BTC");
          if (code !== "BTC") void homeCurrencyService.setHomeCurrency(code);
        }}
      />

      {/* The stable the wallet holds: switching it swaps the cash into the other one. */}
      <ChoiceSheet<DisplayCurrency>
        visible={visible && picker === "cash"}
        onClose={() => setPicker(null)}
        title={t(`${K}.cashCurrency`)}
        subtitle={t(`${K}.cashCurrencySubtitle`)}
        items={DISPLAY_CURRENCIES.map((code) => ({
          key: code,
          label: t(`${K}.currency_${code}`),
          image: CURRENCY_FLAGS[code],
          ...(code === cashCurrency ? { sublabel: t(`${K}.selected`) } : {}),
        }))}
        onSelect={(code) => {
          setPicker(null);
          if (code !== cashCurrency) onPickCashCurrency(code);
        }}
      />
    </>
  );
};

export default SettingsScreen;
