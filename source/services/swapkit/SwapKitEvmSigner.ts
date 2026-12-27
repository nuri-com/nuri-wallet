import { createPublicClient, createWalletClient, encodeFunctionData, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arbitrum, avalanche, base, bsc, gnosis, mainnet, optimism, polygon } from "viem/chains";
import { bytesToHex, zeroize } from "../../lib/crypto";
import { getPrivateKey } from "../../lib/secureKeyStorage";
import { getBaseViemTransport } from "../../lib/rpc/baseRpc";
import { getChainTransport } from "../../lib/rpc/chainRpc";
import { logBroadcastTiming, logPreflightTiming } from "../../lib/preparationSteps";
import type { ChainId } from "../../lib/tokens";
import { ensureBaseMainnetGas } from "../base/BaseTokenTransferService";
import type { ParsedSwapActionTx } from "./SwapKitService";
import { ethereumFees } from "./ethereumFees";
import { swapGasLimit } from "./swapGasLimit";
import {
  assertEvmCallBoundToRoute,
  type SwapKitV2EvmRouteBinding,
} from "./SwapKitV2EvmRouteBinding";

/**
 * Decode a DIRECT ERC-20 spend out of raw calldata, or null when the call is
 * something else.
 *
 * `approve` bounds what a spender MAY take later; these two move the wallet's
 * tokens NOW, to a recipient named in the calldata itself. The server builds
 * this calldata and the wallet never decoded it, so an `execute_evm_call`
 * carrying `transfer(attacker, balance)` was simulated and broadcast with
 * nothing checking the amount or the destination.
 *
 *   transfer(address,uint256)          0xa9059cbb  — two words
 *   transferFrom(address,address,uint256) 0x23b872dd — three words
 *
 * `transferFrom` is included because it can move THIS wallet's tokens whenever
 * a spender allowance exists. Bounded lanes refuse both outright.
 */
function decodeErc20Spend(
  data: string,
): { kind: "transfer" | "transferFrom"; from?: string; to: string; amount: bigint } | null {
  const hex = String(data || "").toLowerCase();
  const body = hex.slice(10);
  if (!/^[0-9a-f]*$/.test(body)) return null;
  if (hex.startsWith("0xa9059cbb") && body.length === 128) {
    return {
      kind: "transfer",
      to: `0x${body.slice(24, 64)}`,
      amount: BigInt(`0x${body.slice(64, 128)}`),
    };
  }
  if (hex.startsWith("0x23b872dd") && body.length === 192) {
    return {
      kind: "transferFrom",
      from: `0x${body.slice(24, 64)}`,
      to: `0x${body.slice(88, 128)}`,
      amount: BigInt(`0x${body.slice(128, 192)}`),
    };
  }
  return null;
}

/**
 * Decode `approve(address,uint256)` out of raw calldata, or null when the call
 * is something else. The wallet must be able to see the SIZE of an allowance it
 * is about to sign even when the server sent no approval metadata alongside it.
 *
 * Selector `0x095ea7b3` = keccak("approve(address,uint256)"), followed by two
 * 32-byte words: the spender (right-aligned) and the amount.
 */
function decodeErc20Approval(data: string): { spender: string; amount: bigint } | null {
  const hex = String(data || "").toLowerCase();
  if (!hex.startsWith("0x095ea7b3")) return null;
  const body = hex.slice(10);
  // Exactly two words. A longer or shorter payload is not a plain approval and
  // must not be waved through by a partial read of it.
  if (body.length !== 128) return null;
  if (!/^[0-9a-f]+$/.test(body)) return null;
  return {
    spender: `0x${body.slice(24, 64)}`,
    amount: BigInt(`0x${body.slice(64, 128)}`),
  };
}

// The chains scanned by swap_sweep. One signer executes the same guarded
// server-prepared action on any of them; adding a chain no longer needs a new
// signer or tracker branch.
const CHAINS = new Map<number, Chain>(
  [mainnet, base, arbitrum, optimism, polygon, bsc, avalanche, gnosis].map((chain) => [
    chain.id,
    chain,
  ]),
);

export const SWAPKIT_SWEEP_CHAIN_IDS = [...CHAINS.keys()];

/** The viem chain for a sweep chain id, for callers that build their own client. */
export const getSweepViemChain = (chainId: number): Chain | undefined => CHAINS.get(chainId);

// The server labels a scanned balance with its own short chain name
// ("arbitrum") or with viem's display name ("Arbitrum One"), depending on which
// scanner produced it, and some items carry no chainId at all. Both spellings
// map here so a label-only item is still resolvable.
const SWEEP_CHAIN_IDS_BY_LABEL = new Map<string, number>([
  ...[...CHAINS.entries()].map(([id, chain]) => [chain.name.toLowerCase(), id] as const),
  ...[...CHAINS.entries()].map(
    ([id, chain]) => [chain.name.toLowerCase().replace(/[^a-z0-9]/g, ""), id] as const,
  ),
  ["ethereum", mainnet.id],
  ["arbitrum", arbitrum.id],
  ["optimism", optimism.id],
  ["polygon", polygon.id],
  ["gnosis", gnosis.id],
  ["base", base.id],
  ["bsc", bsc.id],
  ["avalanche", avalanche.id],
]);

/** The sweep chain id for a server chain label, or undefined when unknown. */
export const getSweepChainIdByLabel = (label: string): number | undefined =>
  SWEEP_CHAIN_IDS_BY_LABEL.get(label.trim().toLowerCase()) ??
  SWEEP_CHAIN_IDS_BY_LABEL.get(
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ""),
  );

const ERC20_APPROVE_ABI = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

const ERC20_ALLOWANCE_ABI = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

async function loadAccount(): Promise<ReturnType<typeof privateKeyToAccount>> {
  const keyBytes = await getPrivateKey("ethereum");
  try {
    return privateKeyToAccount(`0x${bytesToHex(keyBytes)}` as `0x${string}`);
  } finally {
    zeroize(keyBytes);
  }
}

/** A promise's outcome as a value, so two of them can be raced and both
 * awaited without either's refusal escaping unhandled. */
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value): Settled<T> => ({ ok: true, value }),
    (error: unknown): Settled<T> => ({ ok: false, error }),
  );
}

/** Run one preflight sub-step and log how long it took. The log carries the
 * step's fixed name and a duration only: nothing of the order reaches it. */
async function preflightStep<T>(name: string, step: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    const value = await step();
    logPreflightTiming(name, Date.now() - startedAt);
    return value;
  } catch (error) {
    logPreflightTiming(name, Date.now() - startedAt, { outcome: "failed" });
    throw error;
  }
}

/** How often the pre-sign estimate looks again, and how long it may keep looking.
 *
 * A flat poll, not a backoff: a lagging node is no more likely to have caught
 * up after four seconds than after 400 ms, so the wait is spent asking often
 * instead of sleeping long (#2218 — 7.8 s of "Preparing" was mostly this
 * sleep). The total window stays what it was, so a call that needs the chain
 * to show the previous step is refused no earlier than before. */
export const SIMULATION_RETRY_INTERVAL_MS = 400;
export const SIMULATION_RETRY_DEADLINE_MS = 10_000;

export type SimulateRetryOptions = {
  intervalMs?: number;
  deadlineMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called after every attempt, passing or failing, with its number, how long
   * it took, and whether the loop is about to give up: `final` marks the last
   * failing attempt, the one the refusal is raised from (#2229). */
  onAttempt?: (info: {
    attempt: number;
    durationMs: number;
    final: boolean;
    error?: unknown;
  }) => void;
  /** Called once when the loop ends, passing or refusing, so one line can say
   * how many attempts there were and how long they took in all. */
  onDone?: (info: {
    attempts: number;
    durationMs: number;
    outcome: "ok" | "failed";
  }) => void;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run the pre-sign estimate (eth_estimateGas), retrying while it fails. A
 * revert right after an approval is almost always a node that has not applied
 * it yet; a call that is genuinely bad still fails at the deadline and is
 * refused as before.
 */
export async function simulateUntilStateCatchesUp<T>(
  simulate: () => Promise<T>,
  options: SimulateRetryOptions = {},
): Promise<T> {
  const intervalMs = options.intervalMs ?? SIMULATION_RETRY_INTERVAL_MS;
  const deadlineMs = options.deadlineMs ?? SIMULATION_RETRY_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const pause = options.sleep ?? sleep;
  const startedAt = now();
  let attempts = 0;
  for (let attempt = 1; ; attempt += 1) {
    attempts = attempt;
    const attemptStartedAt = now();
    let value: T;
    try {
      value = await simulate();
    } catch (error) {
      // The refusal is the same one as before: nothing is signed until a
      // simulation passes, and the deadline is the whole window there was.
      const final = now() - startedAt >= deadlineMs;
      options.onAttempt?.({
        attempt,
        durationMs: now() - attemptStartedAt,
        final,
        error,
      });
      // The refusal is the same one as before: nothing is signed until an
      // estimate passes, and the deadline is the whole window there was.
      if (final) {
        options.onDone?.({
          attempts,
          durationMs: now() - startedAt,
          outcome: "failed",
        });
        throw error;
      }
      await pause(intervalMs);
      continue;
    }
    options.onAttempt?.({
      attempt,
      durationMs: now() - attemptStartedAt,
      final: false,
    });
    options.onDone?.({ attempts, durationMs: now() - startedAt, outcome: "ok" });
    return value;
  }
}

/** The log lines of one simulation, kept few on purpose (#2229): the first
 * attempt, every attempt that passed, and the one that ended it. A flat poll
 * up to a 10 s deadline is up to ~25 attempts, and a line for each would fill
 * the support dump (160 entries) with the very failure it should explain. One
 * summary line carries how many attempts there were and their total time. */
export function simulationLog(name: string): Pick<SimulateRetryOptions, "onAttempt" | "onDone"> {
  return {
    onAttempt: ({ attempt, durationMs, final, error }) => {
      // A failing attempt in the middle of the poll says nothing a reader can
      // act on; the first and the last say where it started and how it ended.
      if (error && attempt !== 1 && !final) return;
      logPreflightTiming(name, durationMs, {
        attempt,
        outcome: error ? (final ? "failed" : "retry") : "ok",
      });
    },
    onDone: ({ attempts, durationMs, outcome }) =>
      logPreflightTiming(`${name}_total`, durationMs, { attempt: attempts, outcome }),
  };
}

export async function signAndBroadcastSwapKitEvmTx(
  parsed: ParsedSwapActionTx,
  bounds?: {
    maxApprovalUnits?: bigint;
    /** SWEEP LANE ONLY. Sweep calldata is server-built and never decoded, so an
     * approvalless action could ride a leftover allowance and spend past the
     * detected balance — the sweep opts into refusing it. Bounded ORDER flows
     * must NOT set this: the server now emits an explicit `approve` as its own
     * `execute_evm_call` with raw calldata and no `approval` metadata, and that
     * server-authoritative action must be signed, not refused. */
    requireApprovalBound?: boolean;
    onBroadcast?: (hash: `0x${string}`) => void | Promise<void>;
    /** Fires as the preflight's reads start. Its promise is the review's
     * confirmation: the send waits for it alongside the verdict, so a review
     * can be tapped while the reads run and nothing is signed before both are
     * in (#2225). A refusal here (the review was closed) stops the action
     * before anything is signed, like a refused read. */
    onBeforePreflight?: () => void | Promise<void>;
    /** THE irreversible boundary: fires only after the verdict and the
     * confirmation, immediately before sendTransaction. */
    onBeforeBroadcast?: () => void | Promise<void>;
    /** EVM-SOURCE orders: bind every call to the accepted route's contracts
     * (see SwapKitV2EvmRouteBinding). Requires maxApprovalUnits. */
    route?: SwapKitV2EvmRouteBinding;
    /** Fires only when an allowance transaction is actually sent — the status
     * pill says "Approving…" for a route that approves, and never for one that
     * does not. A no-op when the existing allowance already matches. */
    onApproving?: () => void;
  },
): Promise<{ hash: `0x${string}` }> {
  const chain = CHAINS.get(parsed.chainId);
  if (!chain) throw new Error(`SwapKit sweep chain ${parsed.chainId} is not configured.`);

  const account = await loadAccount();
  if (parsed.from && parsed.from.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(`Sweep action is bound to signer ${parsed.from}, not this wallet.`);
  }
  // parseSwapActionTx binds WHICH token may be approved; nothing bounded HOW
  // MUCH. The calldata that follows is server-built and never decoded, so any
  // allowance above the swept balance is spendable beyond it. The ceiling comes
  // from the read-only scan's detected amount, persisted on the order.
  // A DIRECT ERC-20 spend moves money now, to a recipient named only in
  // server-built calldata. No route emits one (deposits are funded through
  // send_asset, pulls through approve + router), so every bounded lane refuses
  // it outright rather than trying to judge its recipient.
  if (
    (bounds?.maxApprovalUnits != null || bounds?.requireApprovalBound || bounds?.route) &&
    decodeErc20Spend(parsed.data)
  ) {
    throw new Error("A bounded order never signs a raw ERC-20 transfer; refusing this calldata.");
  }
  if (parsed.approval && bounds?.route) {
    // Metadata approvals bypass calldata decoding; a route-bound order only
    // signs server calls it can decode.
    throw new Error("A route-bound order does not accept approval metadata; refusing it.");
  }
  if (parsed.approval) {
    if (bounds?.maxApprovalUnits == null) {
      throw new Error("Sweep approval has no detected-amount bound.");
    }
    if (parsed.approval.amount > bounds.maxApprovalUnits) {
      throw new Error("Sweep approval exceeds the detected balance.");
    }
  } else if (bounds?.requireApprovalBound) {
    // The sweep lane. parseSwapActionTx pins the chain, the target and the
    // approvable token, but the calldata itself is server-built and never
    // decoded — so the approval is the only place an AMOUNT can be bounded. An
    // action carrying no approval would either call the token directly or ride
    // an allowance left over from an earlier route, in both cases spending past
    // the detected balance with nothing checking it. Refuse rather than sign
    // calldata whose size this wallet cannot see.
    throw new Error("Sweep action carries no approval to bound; refusing to sign it.");
  } else if (bounds?.maxApprovalUnits != null) {
    // BOUNDED ORDER LANE. The server emits its `approve` as a plain
    // `execute_evm_call` with raw calldata and NO `approval` metadata, so the
    // branch above never sees it. Decode the calldata itself.
    const rawApproval = decodeErc20Approval(parsed.data);
    if (rawApproval && rawApproval.amount > bounds.maxApprovalUnits) {
      throw new Error(
        `Approval calldata exceeds the accepted deposit: ${rawApproval.amount} > ${bounds.maxApprovalUnits}`,
      );
    }
    if (bounds.route) {
      assertEvmCallBoundToRoute(
        { chainId: parsed.chainId, to: parsed.to, data: parsed.data },
        bounds.route,
        bounds.maxApprovalUnits,
        account.address,
      );
    }
  } else if (bounds?.route) {
    throw new Error("A route-bound EVM call needs the accepted ceiling; refusing to sign it.");
  }

  // Base has its own configured transport; every other sweep chain takes the
  // RPC from lib/rpc/chainRpc rather than viem's built-in default. A bare
  // http() falls back to the chain's public endpoint with no timeout and no
  // retries — on Arbitrum that is what turns a sweep into three "attempt ended
  // without any funds moving" failures, which the server then blocks for 6h.
  // Both fail over to the chain's public node only if the paid RPC throws
  // before it has answered anything; the one shared transport keeps every
  // read and broadcast of this action (approval included) on one provider.
  const transport =
    parsed.chainId === base.id
      ? getBaseViemTransport(undefined, { singleProvider: true })
      : getChainTransport(
          parsed.chainId as ChainId,
          { retryCount: 2, timeout: 10_000 },
          { singleProvider: true },
        );
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ chain, transport, account });
  type Fees = Awaited<ReturnType<typeof ethereumFees>>;
  const send = (tx: { to: `0x${string}`; data: `0x${string}`; gas: bigint }, fees: Fees) =>
    walletClient.sendTransaction({
      account,
      chain,
      ...tx,
      ...fees,
    } as unknown as Parameters<typeof walletClient.sendTransaction>[0]);

  // Exact server-requested allowance for the contract called next. The parser
  // already guarantees spender === transaction target and native value === 0.
  // (Only the sweep lane carries approval metadata; an order's approve is its
  // own action.)
  const ensureAllowance = async () => {
    if (!parsed.approval) return;
    const approval = parsed.approval;
    const approveData = (amount: bigint) =>
      encodeFunctionData({
        abi: ERC20_APPROVE_ABI,
        functionName: "approve",
        args: [approval.spender, amount],
      });
    const estimateApprove = (amount: bigint, blockNumber?: bigint) =>
      publicClient.estimateGas({
        account,
        to: approval.token,
        data: approveData(amount),
        ...(blockNumber !== undefined ? { blockNumber } : {}),
      });
    // Returns the block the approval landed in.
    const sendApprove = async (amount: bigint, gas: bigint): Promise<bigint> => {
      const approveHash = await send(
        { to: approval.token, data: approveData(amount), gas },
        await ethereumFees(publicClient, parsed.chainId),
      );
      const receipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
      if (receipt.status !== "success") {
        throw new Error(`Sweep approval reverted onchain: ${approveHash}`);
      }
      return receipt.blockNumber;
    };

    const readAllowance = async (blockNumber?: bigint): Promise<bigint> => {
      const result = await publicClient.call({
        to: approval.token,
        data: encodeFunctionData({
          abi: ERC20_ALLOWANCE_ABI,
          functionName: "allowance",
          args: [account.address, approval.spender],
        }),
        ...(blockNumber !== undefined ? { blockNumber } : {}),
      });
      const data = result.data;
      return !data || data === "0x" ? 0n : BigInt(data);
    };
    const allowance = await preflightStep("evm_allowance_read", () => readAllowance());
    if (allowance !== approval.amount) {
      bounds?.onApproving?.();
      if (allowance === 0n) {
        await preflightStep("evm_allowance_approve", async () =>
          sendApprove(approval.amount, await estimateApprove(approval.amount)),
        );
      } else {
        const resetBlock = await preflightStep("evm_allowance_reset", async () =>
          sendApprove(0n, await estimateApprove(0n)),
        );
        // Read AND estimate at the reset's block. A load-balanced RPC can answer
        // one request from a caught-up node and the next from a lagging one, and
        // an approval priced against the old nonzero allowance runs out of gas.
        // A node without that block errors and is retried; there is no fallback
        // to an unpinned estimate.
        const gas = await simulateUntilStateCatchesUp(
          async () => {
            if ((await readAllowance(resetBlock)) !== 0n) {
              throw new Error("The allowance reset is not visible on the current RPC yet.");
            }
            return estimateApprove(approval.amount, resetBlock);
          },
          {
            ...simulationLog("evm_allowance_sim"),
          },
        );
        await preflightStep("evm_allowance_approve", () => sendApprove(approval.amount, gas));
      }
    }
  };

  // Estimate the exact server action immediately before signing it.
  //
  // The estimate IS the pre-sign simulation: eth_estimateGas executes the
  // call against latest state and fails with the revert for any call that
  // would revert onchain — the same verdict an eth_call gives, measured across
  // eight revert classes on Base (#2226). The separate eth_call that used to
  // run first caught nothing the estimate misses, cost one more RPC round trip
  // per attempt, and was itself the false refusal in ord_ce25311c.
  //
  // Retried briefly: the step before this one is usually the approval, and on
  // Base its receipt can come back before every RPC node has applied it. The
  // estimate then runs against state with no allowance, reverts, and the
  // swap was refused within a second of an approval that had landed. Nothing
  // is signed until one estimate passes, so retrying costs nothing.
  //
  // The estimate always runs, even with a provider advisory: the advisory
  // alone was too low for an OKX-routed swap and ran it out of gas.
  //
  // The estimate and the two fee reads do not depend on each other, so they
  // go out together: sequentially they were five round trips on the app's
  // Base RPC at 0.75–1.4 s each (#2218, #2225); in parallel the preflight
  // costs its slowest read.
  // The gas estimate's own duration is kept and logged once the simulation has
  // passed: inside the poll it would write one line per attempt (#2229), and a
  // refused call never reached an estimate worth naming.
  let gasEstimateMs = 0;
  const simLog = simulationLog("evm_sim");
  // The top-up's price. A failed read changes nothing: the top-up is skipped
  // and the send below stays the verdict (see the top-up block below).
  const readTopUpFee = async (): Promise<bigint | null> => {
    if (parsed.chainId !== base.id) return null;
    try {
      const { maxFeePerGas } = await publicClient.estimateFeesPerGas();
      return maxFeePerGas as bigint;
    } catch {
      return null;
    }
  };
  const readPreflight = async () => {
    await ensureAllowance();
    const [gas, fees, topUpMaxFee]: [bigint, Fees, bigint | null] = await Promise.all([
      simulateUntilStateCatchesUp(
        async () => {
          const estimateStartedAt = Date.now();
          const estimated = await publicClient.estimateGas({
            account,
            to: parsed.to,
            data: parsed.data,
          });
          gasEstimateMs = Date.now() - estimateStartedAt;
          return swapGasLimit(parsed.gasLimit, estimated);
        },
        {
          ...simLog,
          onDone: (info) => {
            simLog.onDone?.(info);
            if (info.outcome === "ok") logPreflightTiming("evm_gas_estimate", gasEstimateMs);
          },
        },
      ),
      preflightStep("evm_fee_estimate", () => ethereumFees(publicClient, parsed.chainId)),
      readTopUpFee(),
    ]);
    return { gas, fees, topUpMaxFee };
  };
  // The review's tap is offered as the reads start and the send waits for
  // both (#2225): whoever reads the review for a few seconds taps a prepared
  // payment, and an early tap waits on the review's pending circle until the
  // verdict is in. The sign gate does not move: nothing is signed until the
  // simulation passed.
  //
  // Whichever refuses first ends the action. A closed review waits for the
  // reads to be over — they may still be sending the approval — so the next
  // preparation of this wallet never overlaps this one's. A refused read
  // waits for nothing: the tap is a waiter without side effects, and the
  // review takes its button away now instead of offering a payment that will
  // not be made.
  const read = settle(readPreflight());
  const tap = settle(Promise.resolve(bounds?.onBeforePreflight?.()));
  const first = await Promise.race([
    read.then((outcome) => ({ outcome })),
    // A closed review is a refusal only once the reads are over.
    tap.then(async (outcome) => {
      if (outcome.ok === false) await read;
      return { outcome };
    }),
  ]);
  if (first.outcome.ok === false) throw first.outcome.error;
  const verdict = await read;
  const confirmation = await tap;
  // A closed review is reported as what it is, whatever the reads came to.
  if (confirmation.ok === false) throw confirmation.error;
  if (verdict.ok === false) throw verdict.error;
  const { gas, fees, topUpMaxFee } = verdict.value;

  // A Base swap is paid from the wallet's own ETH, and the node refuses the
  // broadcast unless the balance covers the whole gas limit at the maximum fee,
  // whatever the swap ends up using. The background top-up only looks at the
  // cost of a plain token send, so a wallet holding a little ETH was never
  // topped up and failed every route with a large limit (2026-11-11: 39.4
  // micro-ETH held, 3,056,975 gas at 0.0132 gwei = 40.4 needed, twice). Ask the
  // faucet for exactly this call, with a quarter of headroom for a fee that
  // moves before the send. A failed read or a refused top-up changes nothing:
  // the send below stays the verdict.
  if (parsed.chainId === base.id && topUpMaxFee !== null) {
    try {
      await preflightStep("evm_gas_topup", () =>
        ensureBaseMainnetGas(account.address, {
          awaitConfirmation: true,
          minWei: (gas * topUpMaxFee * 5n) / 4n,
        }),
      );
    } catch {}
  }
  // Fees are read above, before the STARTED marker: an interrupted read must
  // leave an unsent action retryable, not marked as broadcast.
  await bounds?.onBeforeBroadcast?.();
  // Counted from the send's start, which is the tap for a Base source (its
  // beforeFunding is a no-op) but not in general, so this is the send's own
  // duration and the tap line stands on its own.
  const sendStartedAt = Date.now();
  const hash = await send({ to: parsed.to, data: parsed.data, gas }, fees);
  // The hash is the one timestamp the dump lacked: the transaction is on the
  // network from here (#2221).
  logBroadcastTiming("hash", sendStartedAt);
  await bounds?.onBroadcast?.(hash);
  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Sweep action reverted onchain: ${hash}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Sweep action reverted onchain:")) {
      throw error;
    }
    // sendTransaction already returned the network-assigned hash. A public RPC
    // may lag or time out while reading the receipt; losing the hash here makes
    // the parent rebuild and sign the action again. Return it so swap_track can
    // reconcile the one broadcast instead of risking a duplicate.
    console.log(
      `[SwapKitEvmSigner] receipt unavailable after broadcast hash=${hash} err=${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { hash };
}
