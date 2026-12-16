// Wallet-side WalletConnect (Reown WalletKit): lets Stripe and Coinbase crypto
// checkouts, and any other site, pay from the Nuri wallet. The wallet's own EOA
// signs; every request is validated by lib/walletconnect/wcPolicy first and the
// user confirms it on a sheet before anything is signed.
// SECURITY: nothing here logs calldata, typed data or messages.
import "./walletConnectPolyfills";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Core } from "@walletconnect/core";
import { buildApprovedNamespaces, getSdkError } from "@walletconnect/utils";
import { WalletKit, type WalletKitTypes } from "@reown/walletkit";
import { AppState } from "react-native";
import { decodeFunctionResult, encodeFunctionData, keccak256, parseAbi } from "viem";
import { IS_MAINNET } from "../../config/network";
import { getEthereumAddress } from "../../lib/secureKeyStorage";
import { withFallback } from "../../lib/rpc/chainRpc";
import type { ChainId } from "../../lib/tokens";
import {
  checkWcRequest,
  eip155Account,
  eip155Chain,
  parseEip155Chain,
  sessionChainIds,
  WC_EVENTS,
  WC_METHODS,
  wcSupportedChains,
  type WcRejection,
  type WcRequest,
} from "../../lib/walletconnect/wcPolicy";
import { log } from "../logging/LoggerService";
import {
  eoaWalletConnectSigner,
  type PreparedWcTx,
  type WalletConnectSigner,
} from "./WalletConnectSigner";
import {
  walletConnectStore,
  type WcSessionInfo,
  type WcSite,
  type WcTrust,
} from "./walletConnectStore";

// Public Reown project id (the pay page uses the same one).
const WALLETCONNECT_PROJECT_ID = "904c290f5462772351a15b83ad086d88";
const WC_STORAGE_PREFIX = "wc@2";
const SUPPORTED = wcSupportedChains(IS_MAINNET);

type Kit = Awaited<ReturnType<typeof WalletKit.init>>;
type Proposal = WalletKitTypes.SessionProposal;

let kit: Kit | null = null;
let starting: Promise<Kit | null> | null = null;
let signer: WalletConnectSigner = eoaWalletConnectSigner;
// Bumped by a reset. Work that started before it (token lookups, prompts being
// built) checks it after every await and drops itself, so nothing is shown or
// signed for a wallet or session that has been revoked.
let generation = 0;

/** Answers the user gives to a prompt; kept outside the store so the store stays plain data. */
const handlers = new Map<
  string,
  {
    approve: () => Promise<{ ok: true } | { ok: false; message: string }>;
    reject: () => Promise<void>;
  }
>();

const ERC20_ABI = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

const siteOf = (
  metadata: { name?: string; url?: string; icons?: string[] } | undefined,
): WcSite => ({
  name: metadata?.name?.slice(0, 80) || "Unknown site",
  url: metadata?.url?.slice(0, 200) || "",
  icon: metadata?.icons?.[0] ?? null,
});

const trustOf = (verifyContext: unknown): WcTrust => {
  const validation = (verifyContext as { verified?: { validation?: string } } | undefined)?.verified
    ?.validation;
  return validation === "VALID" ? "valid" : validation === "INVALID" ? "invalid" : "unknown";
};

const sdkError = async (key: string) => {
  return getSdkError(key as Parameters<typeof getSdkError>[0]);
};

const REJECTION_KEY: Record<WcRejection, string> = {
  unsupported_method: "UNSUPPORTED_METHODS",
  unsupported_chain: "UNSUPPORTED_CHAINS",
  chain_not_in_session: "UNSUPPORTED_CHAINS",
  wrong_account: "UNSUPPORTED_ACCOUNTS",
  invalid_params: "INVALID_METHOD",
};

// A signed payment is stored before it is broadcast, per request, so a retry
// (or the same request restored after an app restart) re-broadcasts those exact
// bytes instead of signing a second payment with a new nonce. It is kept until
// the site has actually been answered.
const PREPARED_TX_PREFIX = "wc-prepared:";
const HEX = /^0x[0-9a-f]+$/i;

type PreparedRecord = { key: string; account: string; prepared: PreparedWcTx };

/** Same-process copy of records already stored: a retry never depends on reading storage back. */
const preparedInMemory = new Map<string, PreparedRecord>();

/**
 * The payment already signed for this request, or null only when storage
 * verifiably holds none. A failed read, unparsable data, or a record for
 * another request, wallet or chain throws: approval then stops instead of
 * signing a second payment.
 */
async function loadPreparedTx(
  key: string,
  account: string,
  chainId: number,
): Promise<PreparedWcTx | null> {
  let record: unknown = preparedInMemory.get(key);
  if (record === undefined) {
    const raw = await AsyncStorage.getItem(`${PREPARED_TX_PREFIX}${key}`);
    if (raw === null) return null;
    record = JSON.parse(raw);
  }
  const r = record as Partial<PreparedRecord> | null;
  const p = r?.prepared as Partial<PreparedWcTx> | undefined;
  if (
    !r ||
    r.key !== key ||
    typeof r.account !== "string" ||
    r.account.toLowerCase() !== account.toLowerCase() ||
    !p ||
    p.chainId !== chainId ||
    typeof p.raw !== "string" ||
    !HEX.test(p.raw) ||
    typeof p.hash !== "string" ||
    keccak256(p.raw as `0x${string}`) !== p.hash
  ) {
    throw new Error("Stored payment for this request is unreadable; not signing another");
  }
  return p as PreparedWcTx;
}

async function savePreparedTx(
  key: string,
  account: string,
  prepared: PreparedWcTx,
): Promise<PreparedWcTx> {
  const record: PreparedRecord = { key, account, prepared };
  // Stored durably before anything is broadcast. If this write fails nothing is
  // cached or sent, so a retry starts from a clean, never-broadcast state.
  await AsyncStorage.setItem(`${PREPARED_TX_PREFIX}${key}`, JSON.stringify(record));
  preparedInMemory.set(key, record);
  return prepared;
}

async function forgetPreparedTx(key: string): Promise<void> {
  preparedInMemory.delete(key);
  try {
    await AsyncStorage.removeItem(`${PREPARED_TX_PREFIX}${key}`);
  } catch {}
}

async function respond(
  topic: string,
  id: number,
  outcome: { result: unknown } | { error: { code: number; message: string } },
) {
  try {
    await respondOrThrow(topic, id, outcome);
  } catch (e) {
    log("[WalletConnect] respond failed", String(e));
  }
}

/** Answers the site, or throws when the answer did not go out. */
async function respondOrThrow(
  topic: string,
  id: number,
  outcome: { result: unknown } | { error: { code: number; message: string } },
) {
  if (!kit) throw new Error("WalletConnect is not running");
  await kit.respondSessionRequest({
    topic,
    response: { id, jsonrpc: "2.0", ...outcome } as never,
  });
}

/** A session ended: the requests it still had waiting can no longer be answered or signed. */
function revokeTopic(topic: string): void {
  const prefix = `request:${topic}:`;
  for (const key of [...handlers.keys()]) {
    if (key.startsWith(prefix)) {
      handlers.delete(key);
      walletConnectStore.removePrompt(key);
    }
  }
}

function refreshSessions(): void {
  if (!kit) {
    walletConnectStore.setSessions([]);
    return;
  }
  const sessions: WcSessionInfo[] = Object.values(kit.getActiveSessions()).map((s) => ({
    topic: s.topic,
    site: siteOf(s.peer?.metadata),
    chains: sessionChainsOf(s),
  }));
  walletConnectStore.setSessions(sessions);
}

function sessionChainsOf(session: {
  namespaces?: Record<string, { chains?: string[]; accounts?: string[] }>;
}): number[] {
  const ns = session.namespaces?.eip155;
  const fromAccounts = (ns?.accounts ?? []).map((a) =>
    parseEip155Chain(a.split(":").slice(0, 2).join(":")),
  );
  return [
    ...new Set([
      ...sessionChainIds(ns?.chains),
      ...fromAccounts.filter((c): c is number => c !== null),
    ]),
  ];
}

/** Chains a proposal names (required or optional) that this wallet supports. */
function proposedChains(params: {
  requiredNamespaces?: Record<string, { chains?: string[] }>;
  optionalNamespaces?: Record<string, { chains?: string[] }>;
}) {
  const named = [params.requiredNamespaces, params.optionalNamespaces].flatMap((group) =>
    Object.entries(group ?? {}).flatMap(
      ([key, ns]) => (ns?.chains as string[] | undefined) ?? [key],
    ),
  );
  return [...new Set(sessionChainIds(named))].filter((c) => SUPPORTED.includes(c));
}

async function buildNamespaces(proposal: Proposal, address: string) {
  const chains = SUPPORTED.map(eip155Chain);
  return buildApprovedNamespaces({
    proposal: proposal.params,
    supportedNamespaces: {
      eip155: {
        chains,
        methods: [...WC_METHODS],
        events: [...WC_EVENTS],
        accounts: SUPPORTED.map((c) => eip155Account(c, address)),
      },
    },
  });
}

async function onProposal(proposal: Proposal): Promise<void> {
  const k = kit;
  if (!k) return;
  const gen = generation;
  const key = `proposal:${proposal.id}`;
  const site = siteOf(proposal.params.proposer?.metadata);
  const reject = async (reasonKey: string) => {
    handlers.delete(key);
    walletConnectStore.removePrompt(key);
    try {
      await k.rejectSession({ id: proposal.id, reason: await sdkError(reasonKey) });
    } catch (e) {
      log("[WalletConnect] rejectSession failed", String(e));
    }
  };
  const address = await getEthereumAddress();
  if (gen !== generation) return;
  if (!address || proposal.verifyContext?.verified?.isScam) {
    await reject("USER_REJECTED");
    return;
  }
  try {
    // A site that needs a chain or method the wallet lacks is refused up front.
    await buildNamespaces(proposal, address);
  } catch {
    walletConnectStore.pushPrompt({ key: `unsupported:${proposal.id}`, kind: "unsupported", site });
    await reject("UNSUPPORTED_CHAINS");
    return;
  }
  handlers.set(key, {
    approve: async () => {
      if (gen !== generation) return { ok: false, message: "gone" };
      try {
        const namespaces = await buildNamespaces(proposal, address);
        await k.approveSession({ id: proposal.id, namespaces });
        refreshSessions();
        handlers.delete(key);
        walletConnectStore.removePrompt(key);
        return { ok: true };
      } catch (e) {
        log("[WalletConnect] approveSession failed", String(e));
        return { ok: false, message: "failed" };
      }
    },
    reject: () => reject("USER_REJECTED"),
  });
  walletConnectStore.pushPrompt({
    key,
    kind: "proposal",
    site,
    trust: trustOf(proposal.verifyContext),
    chains: proposedChains(proposal.params).length
      ? proposedChains(proposal.params)
      : [...SUPPORTED],
  });
}

async function readToken(chainId: number, token: `0x${string}`) {
  try {
    return await withFallback(chainId as ChainId, async (client) => {
      const [symbolData, decimalsData] = await Promise.all([
        client.call({
          to: token,
          data: encodeFunctionData({ abi: ERC20_ABI, functionName: "symbol" }),
        }),
        client.call({
          to: token,
          data: encodeFunctionData({ abi: ERC20_ABI, functionName: "decimals" }),
        }),
      ]);
      if (!symbolData.data || !decimalsData.data) throw new Error("empty");
      const symbol = decodeFunctionResult({
        abi: ERC20_ABI,
        functionName: "symbol",
        data: symbolData.data,
      });
      const decimals = decodeFunctionResult({
        abi: ERC20_ABI,
        functionName: "decimals",
        data: decimalsData.data,
      });
      return { symbol: String(symbol).slice(0, 12), decimals: Number(decimals) };
    });
  } catch {
    return null;
  }
}

type SessionRequestEvent = {
  id: number;
  topic: string;
  params: { request: { method: string; params: unknown }; chainId: string };
  verifyContext?: unknown;
};

async function onRequest(event: SessionRequestEvent): Promise<void> {
  const k = kit;
  if (!k) return;
  const { id, topic } = event;
  const gen = generation;
  const key = `request:${topic}:${id}`;
  if (handlers.has(key)) return;
  const session = k.getActiveSessions()[topic];
  const address = await getEthereumAddress();
  if (gen !== generation) return;
  const { method, params } = event.params.request;
  const refuse = async (reasonKey: string) =>
    respond(topic, id, { error: await sdkError(reasonKey) });
  if (!session || !address) {
    await refuse("USER_REJECTED");
    return;
  }
  const checked = checkWcRequest({
    method,
    params,
    chain: event.params.chainId,
    sessionChains: sessionChainsOf(session),
    supportedChains: SUPPORTED,
    account: address,
  });
  if ("reason" in checked) {
    log("[WalletConnect] request refused", checked.reason);
    await refuse(REJECTION_KEY[checked.reason]);
    return;
  }
  const request: WcRequest = checked.request;

  if (request.method === "wallet_switchEthereumChain") {
    await respond(topic, id, { result: null });
    try {
      await k.emitSessionEvent({
        topic,
        event: { name: "chainChanged", data: request.target },
        chainId: eip155Chain(request.chainId),
      });
    } catch (e) {
      log("[WalletConnect] chainChanged failed", String(e));
    }
    return;
  }

  const token =
    request.method === "eth_sendTransaction" &&
    (request.summary.kind === "token-transfer" || request.summary.kind === "token-approval")
      ? await readToken(request.chainId, request.summary.token)
      : null;
  // The wait above can outlive a disconnect or a reset: nothing is shown then.
  if (gen !== generation || kit !== k || !k.getActiveSessions()[topic]) return;

  const finish = () => {
    handlers.delete(key);
    walletConnectStore.removePrompt(key);
  };
  handlers.set(key, {
    approve: async () => {
      // The session and the wallet are checked at the moment of signing, and
      // again right before a payment is sent: preparing one can take a while
      // (gas drip, RPC), and a disconnect or reset in between must win.
      const stillAllowed = async () => {
        const current = await getEthereumAddress();
        return (
          gen === generation &&
          kit === k &&
          !!k.getActiveSessions()[topic] &&
          !!current &&
          current.toLowerCase() === address.toLowerCase()
        );
      };
      if (!(await stillAllowed())) {
        finish();
        return { ok: false, message: "gone" };
      }
      try {
        let result: string;
        switch (request.method) {
          case "eth_sendTransaction": {
            // Signed once, then only ever re-broadcast: a retry after a lost
            // answer sends the same bytes (same nonce), so it cannot pay twice.
            // A failure before signing leaves nothing stored and stays retryable.
            let prepared = await loadPreparedTx(key, address, request.chainId);
            let fresh = false;
            if (!prepared) {
              const signed = await signer.prepareTransaction(request.chainId, request.tx);
              if (!(await stillAllowed())) {
                finish();
                return { ok: false, message: "gone" };
              }
              prepared = await savePreparedTx(key, address, signed);
              fresh = true;
            }
            if (!(await stillAllowed())) {
              finish();
              // Signed here and never sent: its record must not outlive the revocation.
              if (fresh) await forgetPreparedTx(key);
              return { ok: false, message: "gone" };
            }
            result = await signer.broadcastTransaction(prepared);
            break;
          }
          case "eth_signTypedData_v4":
            result = await signer.signTypedData(request.typedData);
            break;
          default:
            result = await signer.signMessage(request.message);
        }
        // The stored payment is dropped only once the site has the answer: a
        // request restored after a failed answer re-sends the same payment.
        await respondOrThrow(topic, id, { result });
        finish();
        await forgetPreparedTx(key);
        return { ok: true };
      } catch (e) {
        log(
          "[WalletConnect] signing failed",
          e instanceof Error ? e.message.slice(0, 200) : "error",
        );
        // The site hears it failed and the user can try again or decline.
        return { ok: false, message: e instanceof Error ? e.message : "failed" };
      }
    },
    reject: async () => {
      finish();
      // A stored payment may already be onchain: its record stays until reset.
      await refuse("USER_REJECTED");
    },
  });
  walletConnectStore.pushPrompt({
    key,
    kind: "request",
    site: siteOf(session.peer?.metadata),
    trust: trustOf(event.verifyContext),
    request,
    token,
  });
}

async function drainPendingRequests(): Promise<void> {
  if (!kit) return;
  for (const pending of kit.getPendingSessionRequests()) {
    await onRequest(pending as unknown as SessionRequestEvent);
  }
}

let foregroundHooked = false;

async function start(): Promise<Kit | null> {
  if (kit) return kit;
  starting ??= (async () => {
    try {
      const core = new Core({ projectId: WALLETCONNECT_PROJECT_ID, telemetryEnabled: false });
      const instance = await WalletKit.init({
        core,
        metadata: {
          name: "Nuri",
          description: "Nuri wallet",
          url: "https://nuri.com",
          icons: ["https://nuri.com/icon.png"],
          redirect: { native: "nuri://" },
        },
      });
      instance.on("session_proposal", (p) => void onProposal(p as unknown as Proposal));
      instance.on("session_request", (r) => void onRequest(r as unknown as SessionRequestEvent));
      instance.on("proposal_expire", ({ id }) => {
        handlers.delete(`proposal:${id}`);
        walletConnectStore.removePrompt(`proposal:${id}`);
      });
      instance.on("session_request_expire", ({ id }) => {
        for (const key of [...handlers.keys()]) {
          if (key.endsWith(`:${id}`) && key.startsWith("request:")) {
            handlers.delete(key);
            walletConnectStore.removePrompt(key);
          }
        }
      });
      instance.on("session_delete", ({ topic }) => {
        revokeTopic(topic);
        refreshSessions();
      });
      kit = instance;
      refreshSessions();
      if (!foregroundHooked) {
        foregroundHooked = true;
        AppState.addEventListener("change", (state) => {
          if (state === "active") void restoreOnForeground();
        });
      }
      await drainPendingRequests();
      return instance;
    } catch (e) {
      log("[WalletConnect] start failed", String(e));
      return null;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

async function restoreOnForeground(): Promise<void> {
  if (!kit) return;
  try {
    if (!kit.core.relayer.connected) await kit.core.relayer.restartTransport();
  } catch (e) {
    log("[WalletConnect] reconnect failed", String(e));
  }
  refreshSessions();
  await drainPendingRequests();
}

/** Start listening (idempotent). Safe to call at every signed-in launch. */
export async function startWalletConnect(): Promise<void> {
  await start();
}

export const isWalletConnectUri = (value: string): boolean =>
  /^wc:[0-9a-f]{64}@2\?/i.test(value.trim());

/** Pair from a `wc:` URI (QR scan, paste or deep link). Returns false when it could not. */
export async function pairWalletConnect(uri: string): Promise<boolean> {
  const instance = await start();
  if (!instance || !isWalletConnectUri(uri)) return false;
  try {
    await instance.pair({ uri: uri.trim() });
    return true;
  } catch (e) {
    log("[WalletConnect] pair failed", String(e));
    return false;
  }
}

export async function disconnectWalletConnectSession(topic: string): Promise<void> {
  if (!kit) return;
  revokeTopic(topic);
  try {
    await kit.disconnectSession({ topic, reason: await sdkError("USER_DISCONNECTED") });
  } catch (e) {
    log("[WalletConnect] disconnect failed", String(e));
  }
  refreshSessions();
}

export async function approveWalletConnectPrompt(key: string) {
  return (await handlers.get(key)?.approve()) ?? ({ ok: false, message: "gone" } as const);
}

export async function rejectWalletConnectPrompt(key: string): Promise<void> {
  const handler = handlers.get(key);
  if (!handler) {
    walletConnectStore.removePrompt(key);
    return;
  }
  await handler.reject();
}

/** Drop a notice prompt that has no answer to give. */
export const dismissWalletConnectNotice = (key: string) => walletConnectStore.removePrompt(key);

/**
 * Logout / wallet replacement: sessions belong to the wallet that approved
 * them, so end them and forget the stored pairing keys.
 */
export async function resetWalletConnect(): Promise<void> {
  // First, before anything is awaited: pending prompts die and in-flight work is fenced off.
  generation += 1;
  handlers.clear();
  preparedInMemory.clear();
  walletConnectStore.reset();
  const instance = kit ?? (await starting);
  if (instance) {
    for (const topic of Object.keys(instance.getActiveSessions())) {
      await Promise.race([
        disconnectWalletConnectSession(topic),
        new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
      ]);
    }
  }
  kit = null;
  handlers.clear();
  preparedInMemory.clear();
  walletConnectStore.reset();
  try {
    const keys = await AsyncStorage.getAllKeys();
    await AsyncStorage.multiRemove(
      keys.filter((k) => k.startsWith(WC_STORAGE_PREFIX) || k.startsWith(PREPARED_TX_PREFIX)),
    );
  } catch {}
}

/** Test seam: swap the signer (a Safe account later). */
export function setWalletConnectSigner(next: WalletConnectSigner): void {
  signer = next;
}
