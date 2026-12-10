// @screen walletconnect.prompt
// The one place a WalletConnect site asks the user for something: connect, pay,
// sign, or "not supported". Drawn like the other reviews (title and Close in the
// top row, facts as rows, Confirm and Decline under them). Mount EXACTLY ONCE:
// it also starts the WalletConnect listener, so a request that arrives while any
// screen is open is answerable from there.
import type React from "react";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Button,
  ButtonText,
  Header,
  IconButton,
  List,
  ListItem,
  ListItemText,
  ListItemTextMuted,
  ListSeparator,
  Scroll,
  Text,
  Topbar,
  TopbarTitle,
  TopbarTrailing,
  View,
} from "@ds";
import { t } from "../../lib/i18n";
import { describeRequest, siteLabel } from "../../lib/walletconnect/wcDisplay";
import { WC_CHAIN_NAMES } from "../../lib/walletconnect/wcPolicy";
import {
  approveWalletConnectPrompt,
  dismissWalletConnectNotice,
  rejectWalletConnectPrompt,
  startWalletConnect,
} from "../../services/walletconnect/WalletConnectService";
import { type WcPrompt, walletConnectStore } from "../../services/walletconnect/walletConnectStore";
import AppFooter from "../AppFooter";
import DsSheetHost from "../DsSheetHost";

const K = "screen.WalletConnect";

type Row = { label: string; value: string };

function view(prompt: WcPrompt): {
  title: string;
  rows: Row[];
  warnings: string[];
  body: string | null;
  details: string | null;
} {
  if (prompt.kind === "unsupported") {
    return {
      title: t(`${K}.unsupportedTitle`),
      rows: [],
      warnings: [],
      details: null,
      body: t(`${K}.unsupportedBody`, { site: prompt.site.name }),
    };
  }
  if (prompt.kind === "proposal") {
    return {
      title: t(`${K}.connectTitle`),
      rows: [
        { label: t(`${K}.row_site`), value: siteLabel(prompt.site) },
        {
          label: t(`${K}.row_network`),
          value: prompt.chains.map((c) => WC_CHAIN_NAMES[c] ?? String(c)).join(", "),
        },
      ],
      warnings:
        prompt.trust === "invalid" ? ["invalid"] : prompt.trust === "unknown" ? ["unverified"] : [],
      body: t(`${K}.connectBody`),
      details: null,
    };
  }
  const described = describeRequest({
    request: prompt.request as Parameters<typeof describeRequest>[0]["request"],
    siteName: siteLabel(prompt.site),
    trust: prompt.trust,
    token: prompt.token,
  });
  return {
    title: t(`${K}.${described.title}`),
    rows: described.rows.map((row) => ({
      label: t(`${K}.row_${row.label}`),
      // Addresses are shown whole: a shortened one cannot tell two look-alikes apart.
      value: row.value,
    })),
    warnings: described.warnings,
    body: null,
    details: described.details,
  };
}

const WalletConnectHost: React.FC = () => {
  useEffect(() => {
    void startWalletConnect();
  }, []);
  const { prompts } = useSyncExternalStore(
    walletConnectStore.subscribe,
    walletConnectStore.getSnapshot,
    walletConnectStore.getSnapshot,
  );
  const current = prompts[0] ?? null;
  // The last prompt stays drawn while the sheet slides away.
  const shown = useRef<WcPrompt | null>(null);
  if (current) shown.current = current;
  const prompt = current ?? shown.current;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const key = current?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new prompt starts clean
  useEffect(() => {
    setBusy(false);
    setFailed(false);
    setShowDetails(false);
  }, [key]);

  if (!prompt) return null;
  const { title, rows, warnings, body, details } = view(prompt);
  const notice = prompt.kind === "unsupported";

  const decline = () => {
    if (notice) dismissWalletConnectNotice(prompt.key);
    else void rejectWalletConnectPrompt(prompt.key);
  };
  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    const result = await approveWalletConnectPrompt(prompt.key);
    setBusy(false);
    if (!result.ok) setFailed(true);
  };

  return (
    <DsSheetHost visible={current !== null} onClose={decline} mode="sheet" dismissible={!busy}>
      <Header chrome="transparent">
        <Topbar surface="transparent" layout="fluid">
          <TopbarTitle>{title}</TopbarTitle>
          <TopbarTrailing>
            <IconButton
              icon="cross"
              variant="soft"
              accessibilityLabel={t("common.close")}
              disabled={busy}
              onPress={decline}
            />
          </TopbarTrailing>
        </Topbar>
      </Header>
      {/* One bounded scroll for everything the user has to read (summary, warnings and the
          full payload); the action buttons stay below it, always reachable. */}
      <Scroll>
        <View direction="column" align="stretch" gap="md" paddingTop="sm" paddingBottom="lg">
          {rows.length > 0 ? (
            <List>
              {rows.map((row, index) => (
                <Fragment key={`${row.label}:${index}`}>
                  {index > 0 ? <ListSeparator /> : null}
                  <ListItem>
                    <ListItemTextMuted>{row.label}</ListItemTextMuted>
                    <ListItemText>{row.value}</ListItemText>
                  </ListItem>
                </Fragment>
              ))}
            </List>
          ) : null}
          {body ? (
            <View paddingX="lg">
              <Text size="md" muted>
                {body}
              </Text>
            </View>
          ) : null}
          {warnings.map((warning) => (
            <View key={warning} paddingX="lg">
              <Text size="md" muted>
                {t(`${K}.warn_${warning}`, { site: prompt.site.name })}
              </Text>
            </View>
          ))}
          {details ? (
            <View paddingX="lg" direction="column" align="stretch" gap="sm">
              <Button size="sm" variant="soft" onPress={() => setShowDetails((open) => !open)}>
                <ButtonText>{t(`${K}.${showDetails ? "hideDetails" : "showDetails"}`)}</ButtonText>
              </Button>
              {showDetails ? <Text size="sm">{details}</Text> : null}
            </View>
          ) : null}
          {failed ? (
            <View paddingX="lg">
              <Text size="md" muted>
                {t(`${K}.failed`)}
              </Text>
            </View>
          ) : null}
        </View>
      </Scroll>
      <AppFooter>
        {notice ? (
          <Button size="lg" variant="solid" accent="lilac" onPress={decline}>
            <ButtonText>{t(`${K}.ok`)}</ButtonText>
          </Button>
        ) : (
          <View direction="column" align="stretch" gap="md">
            <Button size="lg" variant="solid" accent="lilac" disabled={busy} onPress={confirm}>
              <ButtonText>
                {busy
                  ? t(`${K}.confirmBusy`)
                  : prompt.kind === "proposal"
                    ? t(`${K}.connect`)
                    : t(`${K}.confirm`)}
              </ButtonText>
            </Button>
            <Button size="lg" variant="soft" disabled={busy} onPress={decline}>
              <ButtonText>{t(`${K}.decline`)}</ButtonText>
            </Button>
          </View>
        )}
      </AppFooter>
    </DsSheetHost>
  );
};

export default WalletConnectHost;
