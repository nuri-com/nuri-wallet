// Emergency withdrawal, Bitcoin side (#1627): the MuSig2 onchain wallet
// without Nuri. Every coin there can be spent by the user's key alone once its
// CSV has passed (about 77 days after the coin confirmed), through the
// wallet's recovery leaf `<user key> CHECKSIGVERIFY <csv> CHECKSEQUENCEVERIFY`.
//
// The screen lists every coin with the date it unlocks; one button sends all
// unlocked coins to an address, the miner fee taken from the coins. One passkey
// for the user's key, no Nuri call: the coins come from Esplora, the key
// material from this device.
import { getNetwork, type NetworkName, Transaction, TxWeightEstimator } from "@arkade-os/sdk";
import { SigHash, TaprootControlBlock } from "@scure/btc-signer";
import { isValidBitcoinAddressMainnet } from "../../lib/bitcoin/address";
import { bytesToHex } from "../../lib/bytes";
import { exitOnchainProvider, offlineClientSigningIdentity } from "../arkade/internal/exitOffline";
import { logArkadeWalletSignTrace } from "../arkade/internal/logging";
import { truncateForLog } from "../arkade/internal/utils";
import { walletService } from "./WalletService";

const DUST_SATS = 330;
const BIP68_TYPE_FLAG = 1 << 22;
const BIP68_VALUE_MASK = 0xffff;

export type OnchainEmergencyCoin = {
  outpoint: string;
  value: number;
  /** Time of the confirming block (unix seconds); null while unconfirmed. */
  confirmedAtSec: number | null;
  /** When the user's key alone can spend it (unix seconds). */
  unlocksAtSec: number | null;
  unlocked: boolean;
};

export type OnchainEmergencyView = {
  address: string;
  coins: OnchainEmergencyCoin[];
  unlockedSats: number;
  lockDays: number;
};

/** Seconds a BIP68 sequence waits; block locks at ~10 minutes a block. */
export function csvSequenceSeconds(sequence: number): number {
  const value = sequence & BIP68_VALUE_MASK;
  return sequence & BIP68_TYPE_FLAG ? value * 512 : value * 600;
}

function networkNameOf(network: "main" | "testnet" | "regtest"): NetworkName {
  return network === "main" ? "bitcoin" : network;
}

type Source = NonNullable<ReturnType<typeof walletService.getMusig2RecoverySource>>;

function requireSource(): Source {
  const source = walletService.getMusig2RecoverySource();
  if (!source) throw new Error("onchain wallet not loaded");
  return source;
}

async function readCoins(source: Source): Promise<{
  coins: (OnchainEmergencyCoin & { txid: string; vout: number })[];
  tipMtpSec: number;
}> {
  const provider = await exitOnchainProvider(networkNameOf(source.network));
  const [raw, tip] = await Promise.all([
    provider.getCoins(source.address),
    provider.getChainTip().catch((): null => null),
  ]);
  const tipMtpSec = tip?.time ?? 0;
  const lockSeconds = csvSequenceSeconds(source.csvSequence);
  const coins = raw.map((coin) => {
    const confirmedAtSec =
      coin.status?.confirmed && typeof coin.status.block_time === "number"
        ? coin.status.block_time
        : null;
    const unlocksAtSec = confirmedAtSec === null ? null : confirmedAtSec + lockSeconds;
    return {
      txid: coin.txid,
      vout: coin.vout,
      outpoint: `${coin.txid}:${coin.vout}`,
      value: coin.value,
      confirmedAtSec,
      unlocksAtSec,
      // Checked against the tip's median time past, as the node does.
      unlocked: unlocksAtSec !== null && tipMtpSec >= unlocksAtSec,
    };
  });
  coins.sort(
    (a, b) =>
      (a.unlocksAtSec ?? Number.POSITIVE_INFINITY) - (b.unlocksAtSec ?? Number.POSITIVE_INFINITY),
  );
  return { coins, tipMtpSec };
}

/** The wallet's coins and when each unlocks. Signs nothing, asks no one but Esplora. */
export async function loadOnchainEmergencyView(): Promise<OnchainEmergencyView | null> {
  const source = walletService.getMusig2RecoverySource();
  if (!source) return null;
  const { coins } = await readCoins(source);
  return {
    address: source.address,
    coins: coins.map(({ txid: _txid, vout: _vout, ...coin }) => coin),
    unlockedSats: coins.filter((coin) => coin.unlocked).reduce((sum, coin) => sum + coin.value, 0),
    lockDays: Math.ceil(csvSequenceSeconds(source.csvSequence) / 86_400),
  };
}

function feeFor(source: Source, inputs: number, destination: string, feeRate: number): number {
  const [controlBlock, scriptWithVersion] = source.leaf;
  const estimator = TxWeightEstimator.create();
  for (let i = 0; i < inputs; i += 1) {
    estimator.addTapscriptInput(
      64,
      scriptWithVersion.length,
      TaprootControlBlock.encode(controlBlock).length,
    );
  }
  estimator.addOutputAddress(destination, getNetwork(networkNameOf(source.network)));
  return Number(estimator.vsize().fee(BigInt(Math.max(1, Math.ceil(feeRate)))));
}

export type OnchainEmergencyQuote = {
  coins: number;
  totalSats: number;
  feeSats: number;
  receiveSats: number;
};

export async function quoteOnchainEmergencyWithdrawal(
  destination: string,
): Promise<OnchainEmergencyQuote | null> {
  const address = String(destination || "").trim();
  if (!isValidBitcoinAddressMainnet(address)) return null;
  const source = walletService.getMusig2RecoverySource();
  if (!source) return null;
  const { coins } = await readCoins(source);
  const ready = coins.filter((coin) => coin.unlocked);
  if (ready.length === 0) return null;
  const provider = await exitOnchainProvider(networkNameOf(source.network));
  const feeRate = (await provider.getFeeRate().catch((): undefined => undefined)) ?? 2;
  const totalSats = ready.reduce((sum, coin) => sum + coin.value, 0);
  const feeSats = feeFor(source, ready.length, address, feeRate);
  return { coins: ready.length, totalSats, feeSats, receiveSats: Math.max(0, totalSats - feeSats) };
}

/**
 * Build the recovery spend: every unlocked coin in, one output, each input on
 * the recovery leaf with the CSV sequence. `sign` adds one tapscript signature
 * per input; the witness is then `<sig> <leaf script> <control block>`.
 */
export async function buildOnchainEmergencyTx(params: {
  source: Pick<Source, "pkScript" | "leaf" | "csvSequence" | "network">;
  coins: { txid: string; vout: number; value: number }[];
  destination: string;
  feeRate: number;
  sign: (tx: Transaction) => Promise<Transaction>;
}): Promise<{ tx: Transaction; feeSats: number; receiveSats: number }> {
  const { source } = params;
  if (params.coins.length === 0) throw new Error("no unlocked coins");
  const totalSats = params.coins.reduce((sum, coin) => sum + coin.value, 0);
  const feeSats = feeFor(source as Source, params.coins.length, params.destination, params.feeRate);
  const receiveSats = totalSats - feeSats;
  if (receiveSats < DUST_SATS) throw new Error("withdrawal below dust after fees");
  const tx = new Transaction({ version: 2 });
  for (const coin of params.coins) {
    tx.addInput({
      txid: coin.txid,
      index: coin.vout,
      tapLeafScript: [source.leaf],
      sequence: source.csvSequence,
      witnessUtxo: { amount: BigInt(coin.value), script: source.pkScript },
      sighashType: SigHash.DEFAULT,
    });
  }
  tx.addOutputAddress(
    params.destination,
    BigInt(receiveSats),
    getNetwork(networkNameOf(source.network)),
  );
  const signed = await params.sign(tx);
  const [controlBlock, scriptWithVersion] = source.leaf;
  const leafScript = scriptWithVersion.subarray(0, -1);
  for (let i = 0; i < signed.inputsLength; i += 1) {
    const sigs = signed.getInput(i).tapScriptSig;
    if (!sigs || sigs.length === 0) throw new Error(`withdrawal input ${i} unsigned`);
    signed.updateInput(i, {
      finalScriptWitness: [sigs[0][1], leafScript, TaprootControlBlock.encode(controlBlock)],
    });
  }
  return { tx: signed, feeSats, receiveSats };
}

/** One passkey for the user's key, then every unlocked coin goes to `destination`. */
export async function withdrawOnchainEmergency(destination: string): Promise<{
  txid: string;
  receiveSats: number;
  feeSats: number;
}> {
  const address = String(destination || "").trim();
  if (!isValidBitcoinAddressMainnet(address)) throw new Error("invalid withdrawal destination");
  const source = requireSource();
  const { coins } = await readCoins(source);
  const ready = coins.filter((coin) => coin.unlocked);
  if (ready.length === 0) throw new Error("no unlocked coins");
  const provider = await exitOnchainProvider(networkNameOf(source.network));
  const feeRate = (await provider.getFeeRate().catch((): undefined => undefined)) ?? 2;
  const identity = await offlineClientSigningIdentity();
  if (bytesToHex(await identity.xOnlyPublicKey()) !== bytesToHex(source.userXOnly)) {
    throw new Error("wallet key does not match the recovery leaf");
  }
  const { tx, feeSats, receiveSats } = await buildOnchainEmergencyTx({
    source,
    coins: ready,
    destination: address,
    feeRate,
    sign: (unsigned) => identity.sign(unsigned),
  });
  const txid = await provider.broadcastTransaction(bytesToHex(tx.extract()));
  logArkadeWalletSignTrace("onchain_emergency_withdrawal_sent", {
    coins: ready.length,
    sats: receiveSats,
    fee: feeSats,
    txid: truncateForLog(txid, 24),
    out: truncateForLog(address, 28),
  });
  return { txid, receiveSats, feeSats };
}
