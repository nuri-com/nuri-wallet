// Exit-branch capture hooks for a ContractManager Nuri builds itself (#1652 T1).
//
// The SDK wires capture inside Wallet.initializeContractManager: with a
// `virtualTxRepository` it passes `onVtxosPersisted` (store the VTXO's unroll
// chain) and `onVtxosSpent` (prune it) to ContractManager.create. The recovery
// default wallet replaces that initializer with its own manager
// (recoveryDefaults.ts), so without these hooks nothing is ever captured.
// This mirrors the SDK 0.5.3 capture (wallet/exit/capture.ts), which the SDK
// does not export. Platform-neutral: no storage imports here.
import {
  ChainedTxType,
  ChainTxType,
  createExitChainResolver,
  type ContractManagerConfig,
  type ExitChainResolver,
  type ExitDataSource,
  type IndexerProvider,
  type Outpoint,
  type VirtualTxRepository,
} from "@arkade-os/sdk";
import { base64 } from "@scure/base";
import { Transaction } from "@scure/btc-signer";

/** SDK defaults (DEFAULT_EXIT_CAPTURE_MODE / DEFAULT_MIN_EXIT_WORTH_SATS). */
const DEFAULT_MODE = "lite";
const DEFAULT_MIN_EXIT_WORTH_SATS = 1_000;

export type ExitCaptureSettings = {
  mode?: "lite" | "full";
  minExitWorthSats?: number;
  sources?: ExitDataSource[];
};

/** The wallet fields the SDK sets from `storage` in Wallet.create. */
export type ExitCaptureWallet = {
  indexerProvider?: unknown;
  virtualTxRepository?: VirtualTxRepository;
  exitDataCapture?: ExitCaptureSettings;
};

export type ExitCaptureHooks = Pick<ContractManagerConfig, "onVtxosPersisted" | "onVtxosSpent">;

type ChainEntry = Awaited<ReturnType<ExitChainResolver["getVtxoChain"]>>[number];

function chainedType(type: ChainEntry["type"]): ChainedTxType {
  switch (type) {
    case ChainTxType.COMMITMENT:
      return ChainedTxType.Commitment;
    case ChainTxType.ARK:
      return ChainedTxType.Ark;
    case ChainTxType.TREE:
      return ChainedTxType.Tree;
    case ChainTxType.CHECKPOINT:
      return ChainedTxType.Checkpoint;
    default:
      return ChainedTxType.Unspecified;
  }
}

/** Parents before children, so position 0 is closest to the commitment. */
function ancestryFirst(chain: ChainEntry[]): ChainEntry[] {
  const ids = new Set(chain.map((entry) => entry.txid));
  const emitted = new Set<string>();
  const ordered: ChainEntry[] = [];
  let remaining = chain;
  while (remaining.length > 0) {
    const next: ChainEntry[] = [];
    for (const entry of remaining) {
      if (entry.spends.every((parent) => !ids.has(parent) || emitted.has(parent))) {
        ordered.push(entry);
        emitted.add(entry.txid);
      } else {
        next.push(entry);
      }
    }
    if (next.length === remaining.length) throw new Error("exit chain has a cycle");
    remaining = next;
  }
  return ordered;
}

async function captureBranch(params: {
  resolver: ExitChainResolver;
  repository: VirtualTxRepository;
  vtxo: Outpoint;
  value: number;
  mode: "lite" | "full";
  minExitWorthSats: number;
}): Promise<void> {
  const { resolver, repository, vtxo, value, mode, minExitWorthSats } = params;
  if (value < minExitWorthSats) return;
  if (await repository.hasBranch(vtxo)) return;
  const ordered = ancestryFirst(await resolver.getVtxoChain(vtxo));
  const psbtByTxid = new Map<string, string>();
  if (mode === "full") {
    const virtual = ordered
      .filter((entry) => chainedType(entry.type) !== ChainedTxType.Commitment)
      .map((entry) => entry.txid);
    if (virtual.length > 0) {
      for (const psbt of await resolver.getVirtualTxs(virtual)) {
        psbtByTxid.set(Transaction.fromPSBT(base64.decode(psbt)).id, psbt);
      }
    }
  }
  await repository.upsertVirtualTxs(
    ordered.map((entry) => {
      const expires = Number(entry.expiresAt);
      return {
        txid: entry.txid,
        psbt: psbtByTxid.get(entry.txid) ?? null,
        expiresAt: Number.isFinite(expires) && expires > 0 ? expires : null,
        type: chainedType(entry.type),
      };
    }),
  );
  await repository.setBranch(
    vtxo,
    ordered.map((entry, position) => ({
      vtxoTxid: vtxo.txid,
      vtxoVout: vtxo.vout,
      virtualTxid: entry.txid,
      position,
    })),
  );
}

/**
 * A VirtualTxRepository that survives a failed initialization. The SDK's
 * SQLite repository caches its first `init()` promise, rejected or not, so one
 * transient open/migration failure would fail every later capture, read and
 * prune for the process. Here a failed call drops the inner repository and the
 * next call builds a fresh one (its schema setup is idempotent), while the SDK
 * keeps holding this same object.
 */
export function retryingVirtualTxRepository(
  create: () => VirtualTxRepository,
): VirtualTxRepository {
  let inner: VirtualTxRepository | null = null;
  const call = async <T>(use: (repository: VirtualTxRepository) => Promise<T>): Promise<T> => {
    const repository = inner ?? create();
    inner = repository;
    try {
      return await use(repository);
    } catch (error) {
      if (inner === repository) inner = null;
      throw error;
    }
  };
  return {
    version: 1,
    clear: () => call((r) => r.clear()),
    upsertVirtualTxs: (txs) => call((r) => r.upsertVirtualTxs(txs)),
    getVirtualTx: (txid) => call((r) => r.getVirtualTx(txid)),
    setBranch: (vtxo, branch) => call((r) => r.setBranch(vtxo, branch)),
    getBranch: (vtxo) => call((r) => r.getBranch(vtxo)),
    hasBranch: (vtxo) => call((r) => r.hasBranch(vtxo)),
    pruneForSpentVtxo: (vtxo) => call((r) => r.pruneForSpentVtxo(vtxo)),
    [Symbol.asyncDispose]: async () => {
      const repository = inner;
      inner = null;
      await repository?.[Symbol.asyncDispose]();
    },
  };
}

/**
 * The capture/prune callbacks the SDK would hand its own ContractManager, for
 * the wallet's configured repository. No repository: no hooks (capture off),
 * exactly as in the SDK. Both are best-effort: a failed capture or prune never
 * fails a sync.
 */
export function exitCaptureHooks(wallet: ExitCaptureWallet): ExitCaptureHooks {
  const repository = wallet.virtualTxRepository;
  if (!repository) return {};
  const capture = wallet.exitDataCapture;
  const resolver = createExitChainResolver({
    indexer: wallet.indexerProvider as IndexerProvider,
    repository,
    extraSources: capture?.sources,
  });
  return {
    onVtxosPersisted: async (_contract, vtxos) => {
      await Promise.all(
        vtxos.map((vtxo) =>
          vtxo.isSpent
            ? undefined
            : captureBranch({
                resolver,
                repository,
                vtxo: { txid: vtxo.txid, vout: vtxo.vout },
                value: vtxo.value,
                mode: capture?.mode ?? DEFAULT_MODE,
                minExitWorthSats: capture?.minExitWorthSats ?? DEFAULT_MIN_EXIT_WORTH_SATS,
              }).catch((): void => undefined),
        ),
      );
    },
    onVtxosSpent: async (outpoints) => {
      for (const outpoint of outpoints) {
        try {
          await repository.pruneForSpentVtxo(outpoint);
        } catch {
          // Best-effort, like the SDK: a stale branch is harmless.
        }
      }
    },
  };
}
