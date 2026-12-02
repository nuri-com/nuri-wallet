// @screen app.settings.exit
// Settings -> Emergency withdrawal (#1627): get bitcoin out without Arkade,
// and without Nuri if need be. Two sections on one screen:
// - Lightning: step 1 puts the coins onchain; step 2, once a coin's lock has
//   passed, pays them out with Nuri (about 7 days) or alone (about 84 days).
//   The screen counts down and says when to come back.
// - Bitcoin wallet: every coin with the date the user's key alone can move it,
//   and one button for every unlocked coin.
// Opened as its own Layer above Settings. The work lives in
// services/arkade/ArkadeExitService and services/bitcoin/OnchainEmergencyService.
import * as Clipboard from "expo-clipboard";
import * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  ButtonIcon,
  ButtonText,
  Header,
  IconButton,
  Screen,
  Scroll,
  Separator,
  Text,
  TextField,
  TextFieldButton,
  Topbar,
  TopbarLeading,
  TopbarTitle,
  View,
} from "@ds";
import ChoiceSheet from "../../components/ChoiceSheet";
import { Layer } from "../../components/LayerHost";
import { copyToClipboard } from "../../lib/copyToClipboard";
import { groupCount } from "../../lib/formatting";
import { getAppLocale, t } from "../../lib/i18n";
import {
  type ArkadeExitPayoutQuote,
  type ArkadeExitView,
  getArkadeExitRunView,
  isValidExitDestination,
  loadArkadeExitView,
  payoutArkadeExit,
  quoteArkadeExitPayout,
  refreshArkadeExitView,
  retryArkadeExit,
  startArkadeExit,
  subscribeArkadeExit,
} from "../../services/arkade/ArkadeExitService";
import type { ExitPayoutPath } from "../../services/arkade/internal/exitPayout";
import {
  loadOnchainEmergencyView,
  type OnchainEmergencyQuote,
  type OnchainEmergencyView,
  quoteOnchainEmergencyWithdrawal,
  withdrawOnchainEmergency,
} from "../../services/bitcoin/OnchainEmergencyService";
import { exitCoinLines, exitDate, exitPayoutReadiness, exitStatusLine } from "./arkadeExitModel";

const K = "screen.ArkadeExit";

const sats = (n: number) => `₿ ${groupCount(n)}`;
const shortAddress = (address: string) =>
  address.length > 20 ? `${address.slice(0, 10)}…${address.slice(-8)}` : address;

type Props = { visible: boolean; onClose: () => void };

const Heading: React.FC<{ title: string }> = ({ title }) => (
  <View direction="column" align="stretch" gap="lg" paddingTop="md">
    <Separator ySpace="none" />
    <Text size="lg" emphasis>
      {title}
    </Text>
  </View>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <View direction="column" align="stretch" gap="xs">
    <Text size="md" muted>
      {label}
    </Text>
    {children}
  </View>
);

const Card: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <View
    variant="soft"
    radius="lg"
    paddingX="lg"
    paddingY="md"
    direction="column"
    align="stretch"
    gap="md"
  >
    {children}
  </View>
);

const CoinRow: React.FC<{ amount: number; lines: string[] }> = ({ amount, lines }) => (
  <View direction="row" align="start" gap="md">
    <View fill="grow-shrink" direction="column" align="stretch">
      <Text size="md" emphasis>
        {sats(amount)}
      </Text>
    </View>
    <View direction="column" align="end">
      {lines.map((line) => (
        <Text key={line} size="md" muted align="end">
          {line}
        </Text>
      ))}
    </View>
  </View>
);

const AddressField: React.FC<{
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  note?: string;
}> = ({ value, onChange, disabled, note }) => {
  const onPaste = useCallback(() => {
    void Clipboard.getStringAsync().then((text) => {
      const raw = String(text || "").trim();
      // A pasted bitcoin: link carries the address before any "?".
      if (raw) onChange(raw.replace(/^bitcoin:/i, "").split("?")[0]);
    });
  }, [onChange]);
  return (
    <Field label={t(`${K}.to`)}>
      <TextField
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        disabled={disabled}
        placeholder={t(`${K}.toPlaceholder`)}
        accessibilityLabel={t(`${K}.to`)}
      >
        <TextFieldButton accessibilityLabel={t("common.paste")} onPress={onPaste}>
          {t("common.paste")}
        </TextFieldButton>
      </TextField>
      {note ? (
        <Text size="md" muted>
          {note}
        </Text>
      ) : null}
    </Field>
  );
};

type Confirm =
  | { kind: "start" }
  | { kind: "payout"; path: ExitPayoutPath; quote: ArkadeExitPayoutQuote }
  | { kind: "onchain"; quote: OnchainEmergencyQuote };

const ArkadeExitScreen: React.FC<Props> = ({ visible, onClose }) => {
  const locale = getAppLocale();
  const [view, setView] = useState<ArkadeExitView>({ phase: "loading" });
  const [onchain, setOnchain] = useState<OnchainEmergencyView | null | "loading" | "error">(
    "loading",
  );
  const [destination, setDestination] = useState("");
  const [onchainDestination, setOnchainDestination] = useState("");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState<"start" | "payout" | "onchain" | null>(null);
  const [failed, setFailed] = useState<"start" | "payout" | "onchain" | null>(null);
  const [onchainSent, setOnchainSent] = useState<number | null>(null);
  // Bumped on open and close: a late answer never lands in a newer visit.
  const generation = useRef(0);

  const load = useCallback(() => {
    const mine = ++generation.current;
    setView({ phase: "loading" });
    setOnchain("loading");
    void loadArkadeExitView().then(
      (next) => {
        if (generation.current !== mine) return;
        setView(next);
        if (next.phase === "running") setDestination(next.destination);
      },
      (error) => {
        if (generation.current !== mine) return;
        setView({ phase: "error", reason: String(error) });
      },
    );
    void loadOnchainEmergencyView().then(
      (next) => {
        if (generation.current === mine) setOnchain(next);
      },
      () => {
        if (generation.current === mine) setOnchain("error");
      },
    );
  }, []);

  useEffect(() => {
    if (!visible) {
      generation.current += 1;
      setConfirm(null);
      setFailed(null);
      setOnchainSent(null);
      return;
    }
    load();
    const unsubscribe = subscribeArkadeExit(() => {
      const running = getArkadeExitRunView();
      if (running) setView(running);
    });
    // The countdown: re-read the chain while the screen is open.
    const timer = setInterval(() => void refreshArkadeExitView(), 60_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [visible, load]);

  const run = useCallback((kind: "start" | "payout" | "onchain", work: () => Promise<void>) => {
    setConfirm(null);
    setBusy(kind);
    setFailed(null);
    const mine = generation.current;
    void work()
      .catch(() => {
        if (generation.current === mine) setFailed(kind);
      })
      .finally(() => setBusy(null));
  }, []);

  const onConfirm = useCallback(() => {
    if (!confirm) return;
    const mine = generation.current;
    if (confirm.kind === "start") {
      run("start", async () => {
        const next = await startArkadeExit();
        if (generation.current === mine) setView(next);
      });
    } else if (confirm.kind === "payout") {
      const path = confirm.path;
      run("payout", async () => {
        const next = await payoutArkadeExit(path, destination);
        if (generation.current === mine) setView(next);
      });
    } else {
      run("onchain", async () => {
        const sent = await withdrawOnchainEmergency(onchainDestination);
        if (generation.current !== mine) return;
        setOnchainSent(sent.receiveSats);
        setOnchain(await loadOnchainEmergencyView());
      });
    }
  }, [confirm, destination, onchainDestination, run]);

  const askPayout = useCallback(
    (path: ExitPayoutPath) => {
      setFailed(null);
      void quoteArkadeExitPayout(path, destination).then(
        (quote) => {
          if (quote) setConfirm({ kind: "payout", path, quote });
          else setFailed("payout");
        },
        () => setFailed("payout"),
      );
    },
    [destination],
  );

  const askOnchain = useCallback(() => {
    setFailed(null);
    void quoteOnchainEmergencyWithdrawal(onchainDestination).then(
      (quote) => {
        if (quote) setConfirm({ kind: "onchain", quote });
        else setFailed("onchain");
      },
      () => setFailed("onchain"),
    );
  }, [onchainDestination]);

  const addressOk = isValidExitDestination(destination);
  const onchainAddressOk = isValidExitDestination(onchainDestination);

  const quote = view.phase === "quote" ? view.quote : null;
  const running = view.phase === "running" ? view : null;
  const twoStep = running !== null && running.coins.length > 0;
  const readiness = twoStep ? exitPayoutReadiness(running.coins, running.nowSec, locale) : null;

  const startLabel =
    quote && quote.shortfallSats > 0
      ? t(`${K}.ctaFund`, { amount: sats(quote.shortfallSats) })
      : t(`${K}.cta`);

  const onchainView = typeof onchain === "object" ? onchain : null;
  const unlockedSats = onchainView?.unlockedSats ?? 0;

  let sheet: { title: string; subtitle: string; label: string } | null = null;
  if (confirm?.kind === "start" && quote) {
    sheet = {
      title: t(`${K}.confirmTitle`, { amount: sats(quote.totalSats) }),
      subtitle: t(`${K}.confirmSubtitle`),
      label: t(`${K}.confirm`),
    };
  } else if (confirm?.kind === "payout") {
    sheet = {
      title: t(`${K}.payTitle`, { amount: sats(confirm.quote.receiveSats) }),
      subtitle: t(`${K}.paySubtitle`, {
        address: destination,
        fee: sats(confirm.quote.feeSats),
      }),
      label: t(`${K}.payConfirm`),
    };
  } else if (confirm?.kind === "onchain") {
    sheet = {
      title: t(`${K}.payTitle`, { amount: sats(confirm.quote.receiveSats) }),
      subtitle: t(`${K}.paySubtitle`, {
        address: onchainDestination,
        fee: sats(confirm.quote.feeSats),
      }),
      label: t(`${K}.payConfirm`),
    };
  }

  return (
    <>
      <Layer visible={visible} onRequestClose={onClose}>
        {/* Opaque canvas: Settings stays mounted behind this Layer. */}
        <View chrome="canvas" direction="column" align="stretch" fill="grow-shrink">
          <Screen>
            <Header safeAreaTop chrome="canvas">
              <Topbar>
                <TopbarLeading>
                  <IconButton
                    icon="chevron-left"
                    variant="soft"
                    accessibilityLabel={t("common.back")}
                    onPress={onClose}
                  />
                </TopbarLeading>
                <TopbarTitle>{t(`${K}.title`)}</TopbarTitle>
              </Topbar>
            </Header>
            <Scroll>
              <View direction="column" align="stretch" gap="lg" paddingX="lg" paddingBottom="xl">
                <Text size="md" muted>
                  {t(`${K}.intro`)}
                </Text>

                {/* ── Lightning ─────────────────────────────────────────── */}
                <Heading title={t(`${K}.lightning`)} />

                {view.phase === "loading" ? (
                  <Text size="md" muted>
                    {t("common.loading")}
                  </Text>
                ) : null}
                {view.phase === "empty" ? (
                  <Text size="md" muted>
                    {t(`${K}.empty`)}
                  </Text>
                ) : null}
                {view.phase === "error" ? (
                  <>
                    <Text size="md" muted>
                      {t(`${K}.loadFailed`)}
                    </Text>
                    <Button size="lg" variant="soft" onPress={load}>
                      <ButtonText>{t("common.tryAgain")}</ButtonText>
                    </Button>
                  </>
                ) : null}

                {quote ? (
                  <>
                    <Text size="md" muted>
                      {t(`${K}.lightningIntro`, {
                        nuriDays: String(quote.nuriDays ?? "?"),
                        aloneDays: String(quote.aloneDays ?? "?"),
                      })}
                    </Text>
                    <Card>
                      {quote.coinValues.map((value, index) => (
                        <CoinRow
                          // Coin values repeat; their order is fixed for this quote.
                          // biome-ignore lint/suspicious/noArrayIndexKey: see above
                          key={index}
                          amount={value}
                          lines={[t(`${K}.coinNotStarted`)]}
                        />
                      ))}
                      <Separator ySpace="none" />
                      <Field label={t(`${K}.fees`)}>
                        <Text size="md">{sats(quote.feeSats)}</Text>
                      </Field>
                    </Card>
                    {quote.shortfallSats > 0 ? (
                      <Card>
                        <Text size="md">
                          {t(`${K}.fundNote`, { amount: sats(quote.shortfallSats) })}
                        </Text>
                        <View direction="row" align="center" gap="sm">
                          <View fill="grow-shrink" direction="column" align="stretch">
                            <Text size="md" mono flow="wrap">
                              {quote.fundingAddress}
                            </Text>
                          </View>
                          <IconButton
                            icon="copy"
                            variant="ghost"
                            accessibilityLabel={t("common.copy")}
                            onPress={() => void copyToClipboard(quote.fundingAddress)}
                          />
                        </View>
                        <Text size="md" muted>
                          {t(`${K}.fundBalance`, { amount: sats(quote.fundingBalanceSats) })}
                        </Text>
                      </Card>
                    ) : null}
                    {quote.skipped > 0 ? (
                      <Text size="md" muted>
                        {t(`${K}.skipped`, { count: String(quote.skipped) })}
                      </Text>
                    ) : null}
                    {failed === "start" ? (
                      <Text size="md" muted>
                        {t(`${K}.startFailed`)}
                      </Text>
                    ) : null}
                    <Button
                      size="lg"
                      variant="solid"
                      accent="lilac"
                      disabled={quote.shortfallSats > 0 || busy !== null}
                      onPress={() => setConfirm({ kind: "start" })}
                    >
                      {busy === "start" ? <ButtonIcon name="spinner" /> : null}
                      <ButtonText>{startLabel}</ButtonText>
                    </Button>
                  </>
                ) : null}

                {running ? (
                  <>
                    <Card>
                      <Field label={t(`${K}.status`)}>
                        <Text size="md">{exitStatusLine(running.progress, locale)}</Text>
                      </Field>
                      {twoStep
                        ? running.coins.map((coin) => (
                            <CoinRow
                              key={coin.outpoint}
                              amount={coin.value}
                              lines={exitCoinLines(coin, running.nowSec, locale)}
                            />
                          ))
                        : null}
                      {!twoStep ? (
                        <Field label={t(`${K}.to`)}>
                          <Text size="md" mono flow="wrap">
                            {running.destination}
                          </Text>
                        </Field>
                      ) : null}
                    </Card>
                    {running.progress.status === "failed" ? (
                      <Button size="lg" variant="soft" onPress={() => void retryArkadeExit()}>
                        <ButtonText>{t("common.tryAgain")}</ButtonText>
                      </Button>
                    ) : null}
                    {running.payouts.map((payout) => (
                      <Text key={payout.txid} size="md" muted>
                        {t(`${K}.paidLine`, {
                          amount: sats(payout.receiveSats),
                          address: shortAddress(payout.destination),
                          state: payout.confirmed ? t(`${K}.paidConfirmed`) : t(`${K}.paidPending`),
                        })}
                      </Text>
                    ))}
                    {readiness?.comeBack ? (
                      <Text size="md" muted>
                        {readiness.comeBack}
                      </Text>
                    ) : null}
                    {twoStep && (readiness?.nuriReady || readiness?.aloneReady) ? (
                      <>
                        <AddressField
                          value={destination}
                          onChange={setDestination}
                          disabled={busy === "payout"}
                          note={t(`${K}.toConfirmNote`)}
                        />
                        {failed === "payout" ? (
                          <Text size="md" muted>
                            {t(`${K}.payFailed`)}
                          </Text>
                        ) : null}
                        {readiness?.nuriReady ? (
                          <Button
                            size="lg"
                            variant="solid"
                            accent="lilac"
                            disabled={!addressOk || busy !== null}
                            onPress={() => askPayout("nuri")}
                          >
                            {busy === "payout" ? <ButtonIcon name="spinner" /> : null}
                            <ButtonText>{t(`${K}.payNuri`)}</ButtonText>
                          </Button>
                        ) : null}
                        {readiness?.aloneReady ? (
                          <Button
                            size="lg"
                            variant={readiness.nuriReady ? "soft" : "solid"}
                            accent="lilac"
                            disabled={!addressOk || busy !== null}
                            onPress={() => askPayout("alone")}
                          >
                            {busy === "payout" && !readiness.nuriReady ? (
                              <ButtonIcon name="spinner" />
                            ) : null}
                            <ButtonText>{t(`${K}.payAlone`)}</ButtonText>
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </>
                ) : null}

                {/* ── Bitcoin wallet ────────────────────────────────────── */}
                <Heading title={t(`${K}.onchain`)} />

                {onchain === "loading" ? (
                  <Text size="md" muted>
                    {t("common.loading")}
                  </Text>
                ) : null}
                {onchain === "error" ? (
                  <Text size="md" muted>
                    {t(`${K}.loadFailed`)}
                  </Text>
                ) : null}
                {onchain === null ? (
                  <Text size="md" muted>
                    {t(`${K}.onchainUnavailable`)}
                  </Text>
                ) : null}
                {onchainView ? (
                  <>
                    {onchainView.coins.length === 0 ? (
                      <Text size="md" muted>
                        {t(`${K}.onchainEmpty`)}
                      </Text>
                    ) : (
                      <Text size="md" muted>
                        {t(`${K}.onchainIntro`, { days: String(onchainView.lockDays) })}
                      </Text>
                    )}
                    {onchainView.coins.length === 0 ? null : (
                      <Card>
                        {onchainView.coins.map((coin) => (
                          <CoinRow
                            key={coin.outpoint}
                            amount={coin.value}
                            lines={[
                              coin.unlocked
                                ? t(`${K}.onchainUnlocked`)
                                : coin.unlocksAtSec === null
                                  ? t(`${K}.onchainUnconfirmed`)
                                  : t(`${K}.onchainUnlocks`, {
                                      date: exitDate(coin.unlocksAtSec, locale),
                                    }),
                            ]}
                          />
                        ))}
                      </Card>
                    )}
                    {onchainSent !== null ? (
                      <Text size="md" muted>
                        {t(`${K}.onchainSent`, { amount: sats(onchainSent) })}
                      </Text>
                    ) : null}
                    {unlockedSats > 0 ? (
                      <>
                        <AddressField
                          value={onchainDestination}
                          onChange={setOnchainDestination}
                          disabled={busy === "onchain"}
                        />
                        {failed === "onchain" ? (
                          <Text size="md" muted>
                            {t(`${K}.payFailed`)}
                          </Text>
                        ) : null}
                        <Button
                          size="lg"
                          variant="solid"
                          accent="lilac"
                          disabled={!onchainAddressOk || busy !== null}
                          onPress={askOnchain}
                        >
                          {busy === "onchain" ? <ButtonIcon name="spinner" /> : null}
                          <ButtonText>
                            {t(`${K}.onchainCta`, { amount: sats(unlockedSats) })}
                          </ButtonText>
                        </Button>
                      </>
                    ) : null}
                  </>
                ) : null}
              </View>
            </Scroll>
          </Screen>
        </View>
      </Layer>

      {sheet ? (
        <ChoiceSheet<"confirm">
          visible={visible && confirm !== null}
          onClose={() => setConfirm(null)}
          title={sheet.title}
          subtitle={sheet.subtitle}
          items={[{ key: "confirm", label: sheet.label }]}
          onSelect={onConfirm}
        />
      ) : null}
    </>
  );
};

export default ArkadeExitScreen;
