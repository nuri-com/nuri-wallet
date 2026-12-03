// Settings -> Emergency withdrawal (#1627): move every Arkade coin to Bitcoin
// without Arkade, with Nuri or without it.
//
// Two steps, because the payout can only go out weeks after the start:
//
// 1. Onchain. `prepare` (one passkey) signs the fee splitter and the CPFP
//    children from the client key's onchain wallet. The SDK also pre-signs a
//    payout per coin; those are dropped, so only the steps that put the coins
//    onchain are stored. A keyless executor drives them from the chain alone,
//    so they resume after a restart with no prompt.
// 2. Payout. Each coin's two timelocks start when its own transaction
//    confirms: with Nuri after the Arkade exit delay (about 7 days), alone
//    after that plus Nuri's CSV (about 84 days). The screen counts down to
//    both and tells the user when to come back; then the user confirms the
//    address again and signs one payout of every ready coin (exitPayout.ts).
//
// The tree transactions come from the exit branches the wallet captured
// (#1652 T1), so the exit does not need the Arkade indexer. Quote, prepare,
// resume and the payout without Nuri never boot the Arkade wallet nor ask Nuri:
// they run from this device's stored contracts and coins plus Bitcoin
// transport (exitOffline.ts). Only the payout with Nuri asks Nuri, for its
// half of the signature.
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  deserializeExitPackage,
  type ExitPackage,
  type ExitQuote,
  exitObserverFor,
  type NetworkName,
  type OnExitObserved,
  serializeExitPackage,
  OnchainWallet,
  type SingleKey,
  type Transaction,
  UnilateralExit,
} from "@arkade-os/sdk";
import { isValidBitcoinAddressMainnet } from "../../lib/bitcoin/address";
import { bytesToHex } from "../../lib/bytes";
import { currentWalletCredId } from "../auth/walletCredential";
import { getBitcoinOnchainSendAddress } from "../bitcoin/BitcoinAddressService";
import { withOutgoingBrowserApproval } from "./internal/browserApproval";
import { buildArkadeOnchainProvider, resolveArkadeEsploraUrl } from "./internal/esploraFailover";
import {
  buildExitPayout,
  exitCoinTxid,
  type ExitPayoutPath,
  exitPathDelayDays,
  exitPathReadyAt,
  isExitPathReady,
  parseExitOutpoint,
  quoteExitPayout,
  type StoredExitCoin,
} from "./internal/exitPayout";
import {
  applyExitEvent,
  type ExitProgress,
  finishExitProgress,
  initialExitProgress,
} from "./internal/exitProgress";
import { watchOnlyClientIdentity } from "./internal/exitKeys";
import {
  buildOfflineExitWallet,
  exitOnchainProvider,
  offlineClientSigningIdentity,
  offlineClientXOnlyHex,
  storedExitCoinsByOutpoint,
} from "./internal/exitOffline";
import { getOrCreateArkadeIdentity } from "./internal/identity";
import { logArkadeWalletSignTrace } from "./internal/logging";
import { getOnchainEsploraUrl } from "./internal/network";
import { createArkadeServerSwapIntent } from "./internal/swapIntents";
import { truncateForLog } from "./internal/utils";
import { getCachedArkadeWallet } from "./internal/walletCache";

const STORE_PREFIX = "nuri:arkade:exit:package:v1:";
// The coins land within hours: poll the chain once a minute.
const POLL_INTERVAL_MS = 60_000;

type StoredPayout = {
  txid: string;
  path: ExitPayoutPath;
  destination: string;
  outpoints: string[];
  receiveSats: number;
  sentAtMs: number;
  /**
   * "pending": signed and journaled before its broadcast, not yet seen on the
   * chain (the broadcast may have been accepted with its answer lost). Absent
   * on records written after a successful broadcast, which read as sent.
   */
  state?: "pending" | "sent";
  /** The signed transaction, kept while pending so a retry re-sends it as is. */
  rawHex?: string;
};

type StoredExit = {
  /** 1: the payout was pre-signed into the package (first builds). 2: two steps. */
  version: 1 | 2;
  credId: string;
  /** Address of the last payout; empty until one was sent. */
  destination: string;
  startedAtMs: number;
  packageJson: string;
  coins?: StoredExitCoin[];
  payouts?: StoredPayout[];
};

export type ArkadeExitQuote = {
  coins: number;
  coinValues: number[];
  totalSats: number;
  /** Fees that put the coins onchain, paid from the funding address. */
  feeSats: number;
  /** Roughly what arrives after the payout's own fee. */
  receiveSats: number;
  fundingAddress: string;
  fundingBalanceSats: number;
  shortfallSats: number;
  /** Days after a coin lands until each payout path is open. */
  nuriDays: number | null;
  aloneDays: number | null;
  /** Coins that cannot be exited with the user's key alone. */
  skipped: number;
};

export type ArkadeExitCoinView = {
  outpoint: string;
  value: number;
  /** Time of the block that confirmed the coin (unix seconds), once onchain. */
  landedAtSec: number | null;
  nuriReadyAtSec: number | null;
  aloneReadyAtSec: number | null;
  /** The payout that spends it, once sent. */
  paidTxid: string | null;
};

export type ArkadeExitPayoutView = {
  txid: string;
  path: ExitPayoutPath;
  destination: string;
  receiveSats: number;
  confirmed: boolean;
};

export type ArkadeExitView =
  | { phase: "loading" }
  | { phase: "empty" }
  | { phase: "error"; reason: string }
  | { phase: "quote"; quote: ArkadeExitQuote }
  | {
      phase: "running";
      destination: string;
      receiveSats: number;
      startedAtMs: number;
      progress: ExitProgress;
      /** Two-step exits: each coin's clocks. Empty for a first-build exit. */
      coins: ArkadeExitCoinView[];
      payouts: ArkadeExitPayoutView[];
      /** The tip's median time past (unix seconds) readiness was judged by. */
      nowSec: number;
      nuriDays: number | null;
      aloneDays: number | null;
    };

type Run = {
  credId: string;
  stored: StoredExit;
  pkg: ExitPackage;
  progress: ExitProgress;
  abort: AbortController;
  landedAtSec: Map<string, number>;
  confirmedPayouts: Set<string>;
  tipMtpSec: number;
};

let run: Run | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

function storeKey(credId: string): string {
  return `${STORE_PREFIX}${credId}`;
}

function requireCredId(): string {
  const credId = currentWalletCredId();
  if (!credId) throw new Error("wallet credential missing");
  return credId;
}

async function readStored(credId: string): Promise<StoredExit | null> {
  const raw = await AsyncStorage.getItem(storeKey(credId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredExit;
    if (
      (parsed?.version !== 1 && parsed?.version !== 2) ||
      parsed.credId !== credId ||
      !parsed.packageJson
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeStored(stored: StoredExit): Promise<void> {
  await AsyncStorage.setItem(storeKey(stored.credId), JSON.stringify(stored));
}

function pathDays(coins: StoredExitCoin[], path: ExitPayoutPath): number | null {
  if (coins.length === 0) return null;
  return Math.max(...coins.map((coin) => exitPathDelayDays(coin, path)));
}

function summarizeQuote(
  quote: ExitQuote,
  coins: StoredExitCoin[],
  unresolvedCoins = 0,
): ArkadeExitQuote {
  const active = quote.vtxos.filter((vtxo) => !vtxo.skipped);
  const payoutFees = active.reduce((sum, vtxo) => sum + (vtxo.sweepFee ?? 0), 0);
  const activeCoins = coins.filter((coin) =>
    active.some((vtxo) => vtxo.outpoint === coin.outpoint),
  );
  return {
    coins: active.length,
    coinValues: active.map((vtxo) => vtxo.value ?? 0),
    totalSats: active.reduce((sum, vtxo) => sum + (vtxo.value ?? 0), 0),
    feeSats: Math.max(0, quote.totals.totalFeeSats - payoutFees),
    receiveSats: quote.totals.recoveredSats,
    fundingAddress: quote.fundingAddress,
    fundingBalanceSats: quote.currentBalanceSats,
    shortfallSats: quote.shortfallSats,
    nuriDays: pathDays(activeCoins, "nuri"),
    aloneDays: pathDays(activeCoins, "alone"),
    skipped: quote.vtxos.length - active.length + unresolvedCoins,
  };
}

function isNoCoinsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no vtxos to exit|no exitable vtxos/i.test(message);
}

/**
 * The exit as `UnilateralExit` sees it, from this device and Bitcoin alone:
 * stored contracts and coins, captured branches, the client key, Esplora. No
 * wallet bootstrap, no Arkade node info, no Nuri call (see exitOffline.ts).
 */
async function exitInputs(identity: SingleKey) {
  const { wallet, networkName, onchainProvider, unresolvedCoins } =
    await buildOfflineExitWallet(identity);
  const onchainWallet = await OnchainWallet.create(identity, networkName, onchainProvider);
  return { wallet, onchainWallet, networkName, unresolvedCoins };
}

async function quoteExit(): Promise<ArkadeExitView> {
  const coinData = await storedExitCoinsByOutpoint();
  const { wallet, onchainWallet, networkName, unresolvedCoins } = await exitInputs(
    watchOnlyClientIdentity(await offlineClientXOnlyHex()),
  );
  try {
    const quote = await UnilateralExit.estimate({
      wallet,
      onchainWallet,
      // The quote only needs a valid output to size the payout.
      sweepAddress: getBitcoinOnchainSendAddress() || onchainWallet.address,
      mode: "funded",
      networkName,
    });
    const coins = [...coinData.values()];
    const summary = summarizeQuote(quote, coins, unresolvedCoins);
    if (summary.coins === 0 && unresolvedCoins > 0) throw new Error("exit branches unavailable");
    if (summary.coins === 0) return { phase: "empty" };
    return { phase: "quote", quote: summary };
  } catch (error) {
    // Coins left out only because no branch could be read: not an empty wallet.
    if (isNoCoinsError(error) && unresolvedCoins > 0) {
      throw new Error("exit branches unavailable");
    }
    if (isNoCoinsError(error)) return { phase: "empty" };
    throw error;
  }
}

function payoutsOf(stored: StoredExit): StoredPayout[] {
  return stored.payouts ?? [];
}

function paidTxidOf(stored: StoredExit, outpoint: string): string | null {
  return payoutsOf(stored).find((payout) => payout.outpoints.includes(outpoint))?.txid ?? null;
}

function runningView(current: Run): ArkadeExitView {
  const coins = current.stored.coins ?? [];
  return {
    phase: "running",
    // Prefilled at the payout: the last address used, else the user's own.
    destination: current.stored.destination || getBitcoinOnchainSendAddress(),
    receiveSats: current.pkg.totals.recoveredSats,
    startedAtMs: current.stored.startedAtMs,
    progress: current.progress,
    coins: coins.map((coin) => {
      const landed = current.landedAtSec.get(coin.outpoint) ?? null;
      return {
        outpoint: coin.outpoint,
        value: coin.value,
        landedAtSec: landed,
        nuriReadyAtSec: exitPathReadyAt(coin, "nuri", landed),
        aloneReadyAtSec: exitPathReadyAt(coin, "alone", landed),
        paidTxid: paidTxidOf(current.stored, coin.outpoint),
      };
    }),
    payouts: payoutsOf(current.stored).map((payout) => ({
      txid: payout.txid,
      path: payout.path,
      destination: payout.destination,
      receiveSats: payout.receiveSats,
      confirmed: current.confirmedPayouts.has(payout.txid),
    })),
    nowSec: current.tipMtpSec,
    nuriDays: pathDays(coins, "nuri"),
    aloneDays: pathDays(coins, "alone"),
  };
}

/**
 * The executor for a signed package from Bitcoin transport alone: no wallet
 * bootstrap, no Arkade node, no Nuri server, no key. A wallet that is already
 * up only lends its Esplora and gets told when a coin lands onchain.
 */
export async function keylessExitExecutor(
  pkg: ExitPackage,
  signal: AbortSignal,
): Promise<InstanceType<typeof UnilateralExit.Executor>> {
  const wallet = getCachedArkadeWallet();
  const provider =
    wallet?.onchainProvider ??
    buildArkadeOnchainProvider(await resolveArkadeEsploraUrl(getOnchainEsploraUrl(pkg.network)));
  if (!provider) throw new Error("bitcoin transport unavailable");
  let onExitObserved: OnExitObserved | undefined;
  if (wallet) {
    try {
      onExitObserved = exitObserverFor(await wallet.getContractManager());
    } catch {
      // Only the balance refresh needs it; the exit does not.
    }
  }
  return new UnilateralExit.Executor(pkg, provider, {
    pollIntervalMs: POLL_INTERVAL_MS,
    signal,
    onExitObserved,
  });
}

/**
 * Read from the chain where each coin and each payout stands: when the coin's
 * own transaction confirmed (both clocks start there) and whether a payout
 * confirmed. Reads only; a failed read keeps what was known.
 */
async function refreshChainState(current: Run): Promise<void> {
  const coins = current.stored.coins ?? [];
  if (coins.length === 0 && payoutsOf(current.stored).length === 0) return;
  let provider: Awaited<ReturnType<typeof exitOnchainProvider>>;
  try {
    provider = await exitOnchainProvider(current.pkg.network as NetworkName);
  } catch {
    return;
  }
  try {
    current.tipMtpSec = (await provider.getChainTip()).time;
  } catch {
    // Without the tip nothing is called ready; the dates still show.
  }
  for (const coin of coins) {
    if (current.landedAtSec.has(coin.outpoint)) continue;
    try {
      const status = await provider.getTxStatus(exitCoinTxid(coin));
      if (status.confirmed) current.landedAtSec.set(coin.outpoint, status.blockTime);
    } catch {}
  }
  const seenPending: string[] = [];
  for (const payout of payoutsOf(current.stored)) {
    if (current.confirmedPayouts.has(payout.txid)) continue;
    try {
      const status = await provider.getTxStatus(payout.txid);
      if (payout.state === "pending") seenPending.push(payout.txid);
      if (status.confirmed) current.confirmedPayouts.add(payout.txid);
    } catch {}
  }
  // A journaled payout the chain knows was sent, whatever its broadcast said.
  if (seenPending.length > 0) await markPayoutsSent(current, seenPending);
  // One still pending after a restart (app closed before or during its
  // broadcast) is re-sent from here: its coins are not offered for a payout,
  // so no button would ever reach it. Keyless, the same signed bytes. Skipped
  // while a payout runs; that payout settles it itself.
  if (
    payoutsOf(current.stored).some((payout) => payout.state === "pending") &&
    !payoutWork.has(current.credId)
  ) {
    try {
      await exclusivePayoutWork(current.credId, () => settlePendingPayouts(current, provider));
    } catch {}
  }
}

const payoutWork = new Map<string, Promise<unknown>>();

/** One payout or settle per account at a time, so a journaled tx has one owner. */
async function exclusivePayoutWork<T>(credId: string, work: () => Promise<T>): Promise<T> {
  for (let held = payoutWork.get(credId); held; held = payoutWork.get(credId)) {
    await held.catch(() => {});
  }
  const pending = work();
  payoutWork.set(credId, pending);
  try {
    return await pending;
  } finally {
    if (payoutWork.get(credId) === pending) payoutWork.delete(credId);
  }
}

async function updatePayouts(
  current: Run,
  update: (payouts: StoredPayout[]) => StoredPayout[],
): Promise<void> {
  const latest = (await readStored(current.credId)) ?? current.stored;
  const next: StoredExit = { ...latest, payouts: update(payoutsOf(latest)) };
  await writeStored(next);
  current.stored = next;
}

function markPayoutsSent(current: Run, txids: string[]): Promise<void> {
  return updatePayouts(current, (payouts) =>
    payouts.map((payout) => {
      if (!txids.includes(payout.txid)) return payout;
      const { rawHex: _rawHex, ...rest } = payout;
      return { ...rest, state: "sent" };
    }),
  );
}

/**
 * Settle every journaled payout before new coins are picked: re-send the same
 * signed transaction (no new signature, no second spend of its inputs). It
 * stays pending, its coins not offered again, unless the chain shows it, or
 * shows it was never accepted: then every input is still unspent and nothing
 * spends them, and its coins are free for a fresh payout.
 */
async function settlePendingPayouts(
  current: Run,
  provider: Awaited<ReturnType<typeof exitOnchainProvider>>,
): Promise<void> {
  for (const payout of payoutsOf(current.stored)) {
    if (payout.state !== "pending") continue;
    if (payout.rawHex) {
      try {
        await provider.broadcastTransaction(payout.rawHex);
        await markPayoutsSent(current, [payout.txid]);
        continue;
      } catch {}
    }
    try {
      await provider.getTxStatus(payout.txid);
      await markPayoutsSent(current, [payout.txid]);
      continue;
    } catch {}
    let unspent = true;
    try {
      for (const outpoint of payout.outpoints) {
        const { txid, vout } = parseExitOutpoint(outpoint);
        const outspends = await provider.getTxOutspends(txid);
        if (outspends[vout]?.spent !== false) unspent = false;
      }
    } catch {
      unspent = false;
    }
    if (!unspent) continue;
    await updatePayouts(current, (payouts) => payouts.filter((p) => p.txid !== payout.txid));
    logArkadeWalletSignTrace("arkade_exit_payout_dropped", {
      txid: truncateForLog(payout.txid, 24),
    });
  }
}

/** The current exit of this account, if one runs. */
export function getArkadeExitRunView(): ArkadeExitView | null {
  const credId = currentWalletCredId();
  return run && run.credId === credId ? runningView(run) : null;
}

export function subscribeArkadeExit(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function startRunner(stored: StoredExit): void {
  if (run && run.credId === stored.credId && !run.abort.signal.aborted) {
    run.stored = stored;
    if (run.progress.status !== "failed") return;
    run.abort.abort();
  } else if (run) {
    run.abort.abort();
  }
  const pkg = deserializeExitPackage(stored.packageJson);
  const previous = run && run.credId === stored.credId ? run : null;
  const current: Run = {
    credId: stored.credId,
    stored,
    pkg,
    progress: initialExitProgress(pkg),
    abort: new AbortController(),
    landedAtSec: previous?.landedAtSec ?? new Map(),
    confirmedPayouts: previous?.confirmedPayouts ?? new Set(),
    tipMtpSec: previous?.tipMtpSec ?? 0,
  };
  run = current;
  emit();
  void (async () => {
    try {
      const executor = await keylessExitExecutor(pkg, current.abort.signal);
      for await (const event of executor) {
        // A different account signed in: this run is not theirs to drive.
        if (currentWalletCredId() !== current.credId) {
          current.abort.abort();
          return;
        }
        current.progress = applyExitEvent(current.progress, event);
        logArkadeWalletSignTrace("arkade_exit_step", {
          step: event.stepIndex,
          kind: event.kind,
          status: event.status,
          txid: truncateForLog(String(event.txid || ""), 24),
          reason: truncateForLog(String(event.reason || ""), 120),
        });
        if (run === current) emit();
      }
      current.progress = finishExitProgress(current.progress);
      await refreshChainState(current);
    } catch (error) {
      if (current.abort.signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      current.progress = { ...current.progress, status: "failed", failure: reason };
      logArkadeWalletSignTrace("arkade_exit_run_failed", { err: truncateForLog(reason, 160) });
    }
    if (run === current) emit();
  })();
}

function isFinished(current: Run): boolean {
  const coins = current.stored.coins ?? [];
  // Pre-signed payouts (first builds, and coins of other scripts) finish when
  // the executor says so; the wallet's own coins when their payout confirmed.
  const presignedDone = current.progress.sweepsTotal === 0 || current.progress.status === "done";
  if (current.stored.version !== 2) return current.progress.status === "done";
  if (!presignedDone) return false;
  return coins.every((coin) => {
    const txid = paidTxidOf(current.stored, coin.outpoint);
    return txid !== null && current.confirmedPayouts.has(txid);
  });
}

/** Screen open: the running exit, or a fresh quote. Signs nothing. */
export async function loadArkadeExitView(): Promise<ArkadeExitView> {
  const credId = requireCredId();
  const stored = await readStored(credId);
  if (stored && run?.credId === credId && isFinished(run)) {
    // A finished exit was shown; the next visit starts fresh for new coins.
    await AsyncStorage.removeItem(storeKey(credId));
    run = null;
  } else if (stored) {
    startRunner(stored);
    const current = run as Run | null;
    if (!current) return { phase: "loading" };
    await refreshChainState(current);
    return runningView(current);
  }
  try {
    return await quoteExit();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logArkadeWalletSignTrace("arkade_exit_quote_failed", { err: truncateForLog(reason, 160) });
    return { phase: "error", reason };
  }
}

/** Re-read the chain for the countdown, without starting anything. */
export async function refreshArkadeExitView(): Promise<ArkadeExitView | null> {
  const credId = currentWalletCredId();
  const current = run;
  if (!current || current.credId !== credId) return null;
  await refreshChainState(current);
  emit();
  return runningView(current);
}

export function isValidExitDestination(address: string): boolean {
  return isValidBitcoinAddressMainnet(String(address || "").trim());
}

/**
 * The confirm tap of step 1: one passkey for the client key, then every
 * transaction that puts the coins onchain is signed and the fee splitter is
 * broadcast. From here on step 1 needs no key. No address is asked: the user
 * picks it at the payout, when the coins are ready.
 */
export async function startArkadeExit(): Promise<ArkadeExitView> {
  const credId = requireCredId();
  if (await readStored(credId)) throw new Error("exit already started");
  // What a payout needs for each coin, read before anything is broadcast.
  const coinData = await storedExitCoinsByOutpoint();
  // The passkey first, right after the tap.
  const identity = await offlineClientSigningIdentity();
  const { wallet, onchainWallet, networkName } = await exitInputs(identity);
  if (currentWalletCredId() !== credId) throw new Error("wallet changed during exit");
  // `prepare` signs a payout per coin and needs an address for it. The wallet's
  // own coins drop theirs below; a coin of another script keeps its payout,
  // so it goes to the user's own Bitcoin address.
  const ownAddress = getBitcoinOnchainSendAddress() || onchainWallet.address;
  const signed = await UnilateralExit.prepare({
    wallet,
    onchainWallet,
    sweepAddress: ownAddress,
    mode: "funded",
    networkName,
  });
  // For the wallet's own coins the pre-signed payouts would fix the address on
  // day 0 and use only the path without Nuri, so step 2 builds them instead. A
  // coin of any other script keeps its pre-signed payout: step 2 has no leaf
  // for it, and without one it would land onchain and stay there.
  const pkg: ExitPackage = {
    ...signed,
    steps: signed.steps.filter((step) => step.kind !== "sweep" || !coinData.has(step.vtxo)),
  };
  const coins = signed.vtxos
    .filter((vtxo) => !vtxo.skipped)
    .map((vtxo) => coinData.get(vtxo.outpoint))
    .filter((coin): coin is StoredExitCoin => Boolean(coin));
  const stored: StoredExit = {
    version: 2,
    credId,
    destination: "",
    startedAtMs: Date.now(),
    packageJson: serializeExitPackage(pkg),
    coins,
    payouts: [],
  };
  // The splitter is already out: keep the package before anything else.
  await writeStored(stored);
  logArkadeWalletSignTrace("arkade_exit_prepared", {
    steps: pkg.steps.length,
    coins: coins.length,
    fees: signed.totals.totalFeeSats,
  });
  startRunner(stored);
  const current = run as Run | null;
  return current ? runningView(current) : { phase: "loading" };
}

/** Try again after a failed step: re-runs the same package from the chain. */
export async function retryArkadeExit(): Promise<void> {
  const stored = await readStored(requireCredId());
  if (stored) startRunner(stored);
}

/** Wallet unlocked: keep driving a started exit. No prompt; it needs no key. */
export async function resumeArkadeExitIfStarted(): Promise<void> {
  const credId = currentWalletCredId();
  if (!credId) return;
  const stored = await readStored(credId);
  if (!stored) return;
  startRunner(stored);
  // Also settles a payout journaled before the app closed (keyless re-send).
  const current = run as Run | null;
  if (current && current.credId === credId) {
    await refreshChainState(current).catch(() => {});
    if (run === current) emit();
  }
}

function readyCoins(current: Run, path: ExitPayoutPath): StoredExitCoin[] {
  return (current.stored.coins ?? []).filter(
    (coin) =>
      paidTxidOf(current.stored, coin.outpoint) === null &&
      isExitPathReady(
        coin,
        path,
        current.landedAtSec.get(coin.outpoint) ?? null,
        current.tipMtpSec,
      ),
  );
}

export type ArkadeExitPayoutQuote = {
  coins: number;
  totalSats: number;
  feeSats: number;
  receiveSats: number;
};

/** What a payout on `path` would send right now. Signs nothing. */
export async function quoteArkadeExitPayout(
  path: ExitPayoutPath,
  destination: string,
): Promise<ArkadeExitPayoutQuote | null> {
  const credId = currentWalletCredId();
  const current = run;
  const address = String(destination || "").trim();
  if (!current || current.credId !== credId || !isValidExitDestination(address)) return null;
  const coins = readyCoins(current, path);
  if (coins.length === 0) return null;
  const networkName = current.pkg.network as NetworkName;
  const provider = await exitOnchainProvider(networkName);
  const feeRate = (await provider.getFeeRate().catch((): undefined => undefined)) ?? 2;
  return quoteExitPayout({ coins, path, destination: address, networkName, feeRate });
}

/**
 * Step 2: pay every coin that is ready on `path` to `destination`, in one
 * transaction. Without Nuri: one passkey for the client key, nothing else.
 * With Nuri: Nuri's approval round co-signs the aggregate leaf; the address
 * and amount are bound in a server intent before the passkey, as for any
 * Bitcoin send.
 */
export async function payoutArkadeExit(
  path: ExitPayoutPath,
  destination: string,
): Promise<ArkadeExitView> {
  const credId = requireCredId();
  return exclusivePayoutWork(credId, () => payoutArkadeExitExclusive(path, destination));
}

async function payoutArkadeExitExclusive(
  path: ExitPayoutPath,
  destination: string,
): Promise<ArkadeExitView> {
  const address = String(destination || "").trim();
  if (!isValidExitDestination(address)) throw new Error("invalid exit destination");
  const credId = requireCredId();
  const stored = await readStored(credId);
  if (!stored || stored.version !== 2) throw new Error("no exit to pay out");
  startRunner(stored);
  const current = run as Run | null;
  if (!current || current.credId !== credId) throw new Error("no exit to pay out");
  await refreshChainState(current);
  const networkName = current.pkg.network as NetworkName;
  const provider = await exitOnchainProvider(networkName);
  // A payout journaled earlier (answer lost, app closed) is settled first, so
  // its coins are never signed into a second spend.
  await settlePendingPayouts(current, provider);
  const coins = readyCoins(current, path);
  if (coins.length === 0) throw new Error("no exit coins ready");
  const feeRate = (await provider.getFeeRate().catch((): undefined => undefined)) ?? 2;
  const quote = quoteExitPayout({ coins, path, destination: address, networkName, feeRate });

  const buildAndSend = async (sign: (tx: Transaction) => Promise<Transaction>) => {
    const { tx, quote: built } = await buildExitPayout({
      coins,
      path,
      destination: address,
      networkName,
      feeRate,
      sign,
    });
    if (currentWalletCredId() !== credId) throw new Error("wallet changed during exit");
    const rawHex = bytesToHex(tx.extract());
    const txid = tx.id;
    // Journal before the broadcast: if the node takes it and the answer is
    // lost, or the app dies here, the next visit finds this payout.
    await updatePayouts(current, (payouts) => [
      ...payouts,
      {
        txid,
        path,
        destination: address,
        outpoints: coins.map((coin) => coin.outpoint),
        receiveSats: built.receiveSats,
        sentAtMs: Date.now(),
        state: "pending",
        rawHex,
      },
    ]);
    try {
      await provider.broadcastTransaction(rawHex);
    } catch (error) {
      // Rejected outright (inputs still unspent) frees the coins again;
      // anything else stays pending and is settled on the next visit.
      await settlePendingPayouts(current, provider);
      emit();
      throw error;
    }
    return { txid, receiveSats: built.receiveSats };
  };

  let sent: { txid: string; receiveSats: number };
  if (path === "alone") {
    const identity = await offlineClientSigningIdentity();
    sent = await buildAndSend((tx) => identity.sign(tx));
  } else {
    const swapIntentId = await createArkadeServerSwapIntent({
      kind: "btc_onchain",
      finalRecipient: address,
      finalAmountSats: quote.receiveSats,
      fundingAddress: address,
      fundingAmountSats: quote.receiveSats,
      op: "arkade_exit_payout_with_nuri",
    });
    sent = await withOutgoingBrowserApproval(
      {
        kind: "bitcoin_offboard",
        title: "Approve Bitcoin Send",
        recipient: address,
        amountSats: quote.receiveSats,
        finalAmountSats: quote.receiveSats,
        note: `Pays out ${quote.receiveSats} sats from the emergency withdrawal.`,
        source: "arkade",
        approvalScope: "direct_send_session",
        swapIntentId,
      },
      async () => {
        const identity = await getOrCreateArkadeIdentity();
        return buildAndSend((tx) => identity.sign(tx));
      },
      {
        detail: `flow=arkade.exit_payout path=nuri sats=${quote.receiveSats} recipient=${truncateForLog(address, 90)}`,
      },
    );
  }

  await markPayoutsSent(current, [sent.txid]);
  const next: StoredExit = { ...current.stored, destination: address };
  await writeStored(next);
  current.stored = next;
  logArkadeWalletSignTrace("arkade_exit_payout_sent", {
    path,
    coins: coins.length,
    sats: sent.receiveSats,
    txid: truncateForLog(sent.txid, 24),
  });
  emit();
  return runningView(current);
}
