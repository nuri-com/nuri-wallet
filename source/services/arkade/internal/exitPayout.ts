// The second half of the emergency withdrawal (#1627): once the exit put a
// Lightning coin onchain, it sits at the coin's own address until one of its
// two timelocks has passed. Then the user picks the address and signs one
// payout that spends every ready coin:
//
// - with Nuri: the aggregate recovery leaf (client + Nuri, MuSig2), ready the
//   Arkade exit delay (about 7 days) after the coin landed;
// - without Nuri: the client recovery leaf (client key alone), ready the exit
//   delay plus Nuri's CSV (about 84 days) after the coin landed.
//
// Both timelocks are relative and start at the same moment: the block that
// confirmed the coin's own transaction. Pure apart from the signer it is
// handed, so the leaf, sequence, fee and witness are all testable offline.
import {
  getNetwork,
  type NetworkName,
  type RelativeTimelock,
  scriptFromTapLeafScript,
  type TapLeafScript,
  Transaction,
  TxWeightEstimator,
} from "@arkade-os/sdk";
import { SigHash, TaprootControlBlock } from "@scure/btc-signer";
import { bytesToHex, hexToBytes } from "../../../lib/bytes";
import {
  ArkadeClientRecoveryContractHandler,
  arkadeTimelockToSequence,
} from "../ArkadeClientRecoveryContract";
import { addArkadeTimelocks } from "../ArkadeServerDecayPolicy";

export type ExitPayoutPath = "nuri" | "alone";

/** One exited coin, as stored when the exit was prepared. */
export type StoredExitCoin = {
  /** `txid:vout` of the coin: its txid is the tx whose confirmation starts the clocks. */
  outpoint: string;
  value: number;
  pkScriptHex: string;
  /** The coin contract's serialized params (client recovery contract). */
  contractParams: Record<string, string>;
};

/** Below this an output is dust and no node relays it. */
const DUST_SATS = 330;
const DAY_SECONDS = 86_400;

export function parseExitOutpoint(outpoint: string): { txid: string; vout: number } {
  const [txid, voutRaw] = String(outpoint || "").split(":");
  const vout = Number(voutRaw);
  if (!/^[0-9a-f]{64}$/i.test(txid || "") || !Number.isInteger(vout) || vout < 0) {
    throw new Error("exit coin outpoint invalid");
  }
  return { txid: txid.toLowerCase(), vout };
}

export function exitCoinTxid(coin: Pick<StoredExitCoin, "outpoint">): string {
  return parseExitOutpoint(coin.outpoint).txid;
}

function timelockSeconds(timelock: RelativeTimelock): number {
  const value = Number(timelock.value);
  // A block-based lock is stated in ~10 minute blocks; only used to show a date.
  return timelock.type === "seconds" ? value : value * 600;
}

function pathTimelock(coin: StoredExitCoin, path: ExitPayoutPath): RelativeTimelock {
  const params = ArkadeClientRecoveryContractHandler.deserializeParams(coin.contractParams);
  return path === "nuri"
    ? params.arkadeCsvTimelock
    : addArkadeTimelocks(params.arkadeCsvTimelock, params.nuriServerCsvTimelock);
}

/** Seconds after the coin landed before this path can pay it out. */
export function exitPathDelaySeconds(coin: StoredExitCoin, path: ExitPayoutPath): number {
  return timelockSeconds(pathTimelock(coin, path));
}

/** Days to state for a path before anything landed, rounded up. */
export function exitPathDelayDays(coin: StoredExitCoin, path: ExitPayoutPath): number {
  return Math.ceil(exitPathDelaySeconds(coin, path) / DAY_SECONDS);
}

/**
 * When the path can pay this coin out (unix seconds), from the time of the
 * block that confirmed the coin. Null while the coin is not onchain yet.
 */
export function exitPathReadyAt(
  coin: StoredExitCoin,
  path: ExitPayoutPath,
  landedAtSec: number | null,
): number | null {
  if (landedAtSec === null || !Number.isFinite(landedAtSec)) return null;
  return landedAtSec + exitPathDelaySeconds(coin, path);
}

/**
 * Whether the node will take the payout now. Seconds locks are checked against
 * the tip's median time past, which trails the block times by about an hour,
 * so a lock compared with the block time alone is called ready early and the
 * broadcast is refused. `tipMtpSec` is that median time past.
 */
export function isExitPathReady(
  coin: StoredExitCoin,
  path: ExitPayoutPath,
  landedAtSec: number | null,
  tipMtpSec: number,
): boolean {
  const readyAt = exitPathReadyAt(coin, path, landedAtSec);
  return readyAt !== null && tipMtpSec >= readyAt;
}

function leafFor(
  coin: StoredExitCoin,
  path: ExitPayoutPath,
): {
  leaf: TapLeafScript;
  sequence: number;
} {
  const script = ArkadeClientRecoveryContractHandler.createScript(coin.contractParams);
  if (!(script.pkScript instanceof Uint8Array)) throw new Error("exit coin script invalid");
  if (bytesToHex(script.pkScript) !== coin.pkScriptHex.toLowerCase()) {
    throw new Error("exit coin contract does not match its script");
  }
  return path === "nuri"
    ? {
        leaf: script.aggregateRecovery(),
        sequence: arkadeTimelockToSequence(pathTimelock(coin, "nuri")),
      }
    : {
        leaf: script.clientRecovery(),
        sequence: arkadeTimelockToSequence(pathTimelock(coin, "alone")),
      };
}

export type ExitPayoutQuote = {
  coins: number;
  totalSats: number;
  feeSats: number;
  receiveSats: number;
};

function payoutFee(
  coins: StoredExitCoin[],
  path: ExitPayoutPath,
  destination: string,
  networkName: NetworkName,
  feeRate: number,
): number {
  const estimator = TxWeightEstimator.create();
  for (const coin of coins) {
    const [controlBlock, scriptWithVersion] = leafFor(coin, path).leaf;
    estimator.addTapscriptInput(
      64,
      scriptWithVersion.length,
      TaprootControlBlock.encode(controlBlock).length,
    );
  }
  estimator.addOutputAddress(destination, getNetwork(networkName));
  return Number(estimator.vsize().fee(BigInt(Math.max(1, Math.ceil(feeRate)))));
}

/** What a payout of these coins sends and costs, at `feeRate` sat/vB. */
export function quoteExitPayout(params: {
  coins: StoredExitCoin[];
  path: ExitPayoutPath;
  destination: string;
  networkName: NetworkName;
  feeRate: number;
}): ExitPayoutQuote {
  const totalSats = params.coins.reduce((sum, coin) => sum + coin.value, 0);
  const feeSats = params.coins.length
    ? payoutFee(params.coins, params.path, params.destination, params.networkName, params.feeRate)
    : 0;
  return {
    coins: params.coins.length,
    totalSats,
    feeSats,
    receiveSats: Math.max(0, totalSats - feeSats),
  };
}

/**
 * Build, sign and finalize the payout: every coin in, one output to the
 * destination, the miner fee taken from the coins. `sign` is the client key
 * (alone) or the Nuri co-sign round (with Nuri); it must return the tx with
 * one tapscript signature per input.
 */
export async function buildExitPayout(params: {
  coins: StoredExitCoin[];
  path: ExitPayoutPath;
  destination: string;
  networkName: NetworkName;
  feeRate: number;
  sign: (tx: Transaction) => Promise<Transaction>;
}): Promise<{ tx: Transaction; quote: ExitPayoutQuote }> {
  if (params.coins.length === 0) throw new Error("no exit coins ready");
  const quote = quoteExitPayout(params);
  if (quote.receiveSats < DUST_SATS) throw new Error("exit payout below dust after fees");
  const tx = new Transaction({ version: 2 });
  const leaves: TapLeafScript[] = [];
  for (const coin of params.coins) {
    const { txid, vout } = parseExitOutpoint(coin.outpoint);
    const { leaf, sequence } = leafFor(coin, params.path);
    leaves.push(leaf);
    tx.addInput({
      txid,
      index: vout,
      tapLeafScript: [leaf],
      sequence,
      witnessUtxo: { amount: BigInt(coin.value), script: hexToBytes(coin.pkScriptHex) },
      sighashType: SigHash.DEFAULT,
    });
  }
  tx.addOutputAddress(
    params.destination,
    BigInt(quote.receiveSats),
    getNetwork(params.networkName),
  );
  const signed = await params.sign(tx);
  for (let i = 0; i < signed.inputsLength; i += 1) {
    const sigs = signed.getInput(i).tapScriptSig;
    if (!sigs || sigs.length === 0) throw new Error(`exit payout input ${i} unsigned`);
    const [controlBlock] = leaves[i];
    signed.updateInput(i, {
      finalScriptWitness: [
        sigs[0][1],
        scriptFromTapLeafScript(leaves[i]),
        TaprootControlBlock.encode(controlBlock),
      ],
    });
  }
  return { tx: signed, quote };
}
