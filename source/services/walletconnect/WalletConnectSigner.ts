// The one place WalletConnect requests turn into signatures. The service talks
// to this interface only, so a later Safe smart account swaps the signer and
// nothing else (typed data then becomes ERC-1271, transactions a Safe execute).
import { createPublicClient, createWalletClient, keccak256 } from "viem";
import { arbitrum, base, baseSepolia, mainnet, optimism, polygon } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, zeroize } from "../../lib/crypto";
import { getChainTransport } from "../../lib/rpc/chainRpc";
import type { ChainId } from "../../lib/tokens";
import { getPrivateKey } from "../../lib/secureKeyStorage";
import { IS_MAINNET } from "../../config/network";
import type { WcTx } from "../../lib/walletconnect/wcPolicy";
import { ensureBaseMainnetGas } from "../base/BaseTokenTransferService";

/** A signed transaction, kept so a retry broadcasts these exact bytes (same nonce) again. */
export type PreparedWcTx = {
  chainId: number;
  raw: `0x${string}`;
  hash: `0x${string}`;
};

export interface WalletConnectSigner {
  /** Fill and sign the transaction exactly as given. Nothing is broadcast. */
  prepareTransaction(chainId: number, tx: WcTx): Promise<PreparedWcTx>;
  /**
   * Broadcast a prepared transaction and return its hash. Safe to call again
   * with the same prepared transaction: it can only ever pay once.
   */
  broadcastTransaction(prepared: PreparedWcTx): Promise<`0x${string}`>;
  signTypedData(typedData: Record<string, unknown>): Promise<`0x${string}`>;
  /** `message` is the hex payload of personal_sign. */
  signMessage(message: `0x${string}`): Promise<`0x${string}`>;
}

const CHAINS: Record<number, typeof base> = {
  1: mainnet as unknown as typeof base,
  10: optimism as unknown as typeof base,
  137: polygon as unknown as typeof base,
  8453: base,
  42161: arbitrum as unknown as typeof base,
  84532: baseSepolia as unknown as typeof base,
};

async function loadAccount(): Promise<ReturnType<typeof privateKeyToAccount>> {
  const keyBytes = await getPrivateKey("ethereum");
  try {
    return privateKeyToAccount(`0x${bytesToHex(keyBytes)}` as `0x${string}`);
  } finally {
    zeroize(keyBytes);
  }
}

function chainOf(chainId: number) {
  const chain = CHAINS[chainId];
  if (!chain) throw new Error(`Unsupported chain ${chainId}`);
  // One transport for the reads and the broadcast: a primary that answered and
  // then dies fails the send instead of broadcasting through another node.
  const transport = getChainTransport(
    chainId as ChainId,
    { timeout: 10_000 },
    { singleProvider: true },
  );
  return { chain, transport };
}

/** The wallet's own key: the same EOA the rest of the app sends from. */
export const eoaWalletConnectSigner: WalletConnectSigner = {
  async prepareTransaction(chainId, tx) {
    const { chain, transport } = chainOf(chainId);
    const account = await loadAccount();
    // A Base wallet with no ETH gets the same gas drip every other Base send gets.
    if (IS_MAINNET && chainId === 8453) {
      await ensureBaseMainnetGas(account.address, { awaitConfirmation: true });
    }
    const publicClient = createPublicClient({ chain, transport });
    const walletClient = createWalletClient({ chain, transport, account });
    // `data` goes out untouched: Stripe's payment reference rides after the ABI args.
    const request = {
      to: tx.to,
      ...(tx.data ? { data: tx.data } : {}),
      ...(tx.value !== undefined ? { value: tx.value } : {}),
    };
    // Fail on a revert now, with the node's reason, instead of paying for it.
    await publicClient.estimateGas({ account, ...request });
    const filled = await walletClient.prepareTransactionRequest({
      account,
      chain,
      ...request,
    } as unknown as Parameters<typeof walletClient.prepareTransactionRequest>[0]);
    const raw = await walletClient.signTransaction(
      filled as unknown as Parameters<typeof walletClient.signTransaction>[0],
    );
    return { chainId, raw, hash: keccak256(raw) };
  },

  async broadcastTransaction(prepared) {
    const { chain, transport } = chainOf(prepared.chainId);
    const publicClient = createPublicClient({ chain, transport });
    try {
      await publicClient.sendRawTransaction({ serializedTransaction: prepared.raw });
      return prepared.hash;
    } catch (error) {
      // A first attempt whose answer was lost may already be in the mempool or
      // mined; the node then refuses the same bytes again. That is a success.
      const known = await publicClient
        .getTransaction({ hash: prepared.hash })
        .then(() => true)
        .catch((): boolean => false);
      if (known) return prepared.hash;
      throw error;
    }
  },

  async signTypedData(typedData) {
    const account = await loadAccount();
    return account.signTypedData(typedData as Parameters<typeof account.signTypedData>[0]);
  },

  async signMessage(message) {
    const account = await loadAccount();
    return account.signMessage({ message: { raw: message } });
  },
};
