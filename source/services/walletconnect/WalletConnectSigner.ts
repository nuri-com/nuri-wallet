// The one place WalletConnect requests turn into signatures. The service talks
// to this interface only, so a later Safe smart account swaps the signer and
// nothing else (typed data then becomes ERC-1271, transactions a Safe execute).
import { createPublicClient, createWalletClient } from "viem";
import { arbitrum, base, baseSepolia, mainnet, optimism, polygon } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, zeroize } from "../../lib/crypto";
import { getChainTransport } from "../../lib/rpc/chainRpc";
import type { ChainId } from "../../lib/tokens";
import { getPrivateKey } from "../../lib/secureKeyStorage";
import { IS_MAINNET } from "../../config/network";
import type { WcTx } from "../../lib/walletconnect/wcPolicy";
import { ensureBaseMainnetGas } from "../base/BaseTokenTransferService";

export interface WalletConnectSigner {
  /** Send the transaction exactly as given and return its real hash. */
  sendTransaction(chainId: number, tx: WcTx): Promise<`0x${string}`>;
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

/** The wallet's own key: the same EOA the rest of the app sends from. */
export const eoaWalletConnectSigner: WalletConnectSigner = {
  async sendTransaction(chainId, tx) {
    const chain = CHAINS[chainId];
    if (!chain) throw new Error(`Unsupported chain ${chainId}`);
    const account = await loadAccount();
    // One transport for the reads and the broadcast: a primary that answered and
    // then dies fails the send instead of broadcasting through another node.
    const transport = getChainTransport(
      chainId as ChainId,
      { timeout: 10_000 },
      { singleProvider: true },
    );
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
    return walletClient.sendTransaction({
      account,
      chain,
      ...request,
    } as unknown as Parameters<typeof walletClient.sendTransaction>[0]);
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
