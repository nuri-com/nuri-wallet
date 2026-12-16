// What the wallet agrees to do for a WalletConnect site. Pure: no network, no keys.
// Everything a site asks is checked here BEFORE the user is asked, so an
// unsupported chain, method or foreign account never reaches the confirm sheet.

export const WC_METHODS = [
  "eth_sendTransaction",
  "eth_signTypedData_v4",
  "personal_sign",
  "wallet_switchEthereumChain",
] as const;
export type WcMethod = (typeof WC_METHODS)[number];

export const WC_EVENTS = ["accountsChanged", "chainChanged"] as const;

const MAINNET_CHAINS = [1, 8453, 137, 42161, 10] as const;
const TESTNET_CHAINS = [84532] as const;

/** Chains the wallet answers for, by network (testnet builds only know Base Sepolia). */
export function wcSupportedChains(isMainnet: boolean): readonly number[] {
  return isMainnet ? MAINNET_CHAINS : TESTNET_CHAINS;
}

export const WC_CHAIN_NAMES: Record<number, string> = {
  1: "Ethereum",
  10: "Optimism",
  137: "Polygon",
  8453: "Base",
  42161: "Arbitrum",
  84532: "Base Sepolia",
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
const QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/;

export const isWcAddress = (value: unknown): value is `0x${string}` =>
  typeof value === "string" && ADDRESS.test(value);

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "eip155:8453" -> 8453, anything else -> null. */
export function parseEip155Chain(chain: unknown): number | null {
  if (typeof chain !== "string") return null;
  const match = /^eip155:([1-9][0-9]{0,14})$/.exec(chain);
  return match ? Number(match[1]) : null;
}

export const eip155Chain = (chainId: number) => `eip155:${chainId}`;
export const eip155Account = (chainId: number, address: string) => `eip155:${chainId}:${address}`;

export type WcRejection =
  | "unsupported_method"
  | "unsupported_chain"
  | "chain_not_in_session"
  | "wrong_account"
  | "invalid_params";

export type WcTxSummary =
  | { kind: "token-transfer"; token: `0x${string}`; to: `0x${string}`; amount: bigint }
  | { kind: "token-approval"; token: `0x${string}`; spender: `0x${string}`; amount: bigint }
  | { kind: "native-transfer"; to: `0x${string}`; value: bigint }
  | { kind: "contract-call"; to: `0x${string}`; value: bigint; selector: string | null };

export type WcTx = {
  to: `0x${string}`;
  data?: `0x${string}`;
  value?: bigint;
};

export type WcTypedDataSummary = {
  primaryType: string;
  verifyingContract: `0x${string}` | null;
  domainName: string | null;
  /** Compact "key: value" lines of the message, for the confirm sheet. */
  fields: { key: string; value: string }[];
};

export type WcRequest =
  | { method: "eth_sendTransaction"; chainId: number; tx: WcTx; summary: WcTxSummary }
  | {
      method: "eth_signTypedData_v4";
      chainId: number;
      /** The exact JSON the site sent; signed as-is. */
      typedData: Record<string, unknown>;
      summary: WcTypedDataSummary;
    }
  | { method: "personal_sign"; chainId: number; message: `0x${string}`; text: string | null }
  | { method: "wallet_switchEthereumChain"; chainId: number; target: number };

export type WcCheck = { ok: true; request: WcRequest } | { ok: false; reason: WcRejection };

const fail = (reason: WcRejection): WcCheck => ({ ok: false, reason });

/** ERC-20 transfer / approve calldata, tolerating trailing bytes (Stripe appends a payment reference). */
export function decodeTxSummary(tx: WcTx): WcTxSummary {
  const value = tx.value ?? 0n;
  const data = tx.data ?? "0x";
  if (data === "0x") return { kind: "native-transfer", to: tx.to, value };
  const selector = data.length >= 10 ? data.slice(0, 10).toLowerCase() : null;
  const hasTwoWords = data.length >= 10 + 128;
  if (value === 0n && hasTwoWords && (selector === "0xa9059cbb" || selector === "0x095ea7b3")) {
    const addressWord = data.slice(10, 74);
    // An address word has 12 zero bytes in front; anything else is not a plain ERC-20 call.
    if (/^0{24}[0-9a-fA-F]{40}$/.test(addressWord)) {
      const who = `0x${addressWord.slice(24)}` as `0x${string}`;
      const amount = BigInt(`0x${data.slice(74, 138)}`);
      return selector === "0xa9059cbb"
        ? { kind: "token-transfer", token: tx.to, to: who, amount }
        : { kind: "token-approval", token: tx.to, spender: who, amount };
    }
  }
  return { kind: "contract-call", to: tx.to, value, selector };
}

function parseTx(raw: unknown, account: string): WcTx | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.from !== undefined && (!isWcAddress(o.from) || !sameAddress(o.from, account))) return null;
  // No `to` would deploy a contract; the wallet does not sign those.
  if (!isWcAddress(o.to)) return null;
  const tx: WcTx = { to: o.to };
  const data = o.data ?? o.input;
  if (data !== undefined && data !== null) {
    if (typeof data !== "string" || !HEX.test(data)) return null;
    tx.data = data as `0x${string}`;
  }
  if (o.value !== undefined && o.value !== null) {
    if (typeof o.value !== "string" || !QUANTITY.test(o.value)) return null;
    tx.value = BigInt(o.value);
  }
  return tx;
}

function fieldText(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function parseTypedData(
  raw: unknown,
  chainId: number,
): { typedData: Record<string, unknown>; summary: WcTypedDataSummary } | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const td = parsed as Record<string, unknown>;
  const { types, primaryType, domain, message } = td;
  if (!types || typeof types !== "object" || typeof primaryType !== "string") return null;
  if (!message || typeof message !== "object") return null;
  const dom = (domain && typeof domain === "object" ? domain : {}) as Record<string, unknown>;
  // A signature for another chain must not be obtainable through this one.
  if (dom.chainId !== undefined && dom.chainId !== null) {
    const domainChain = typeof dom.chainId === "string" ? Number(dom.chainId) : dom.chainId;
    if (domainChain !== chainId) return null;
  }
  const fields = Object.entries(message as Record<string, unknown>).map(([key, value]) => ({
    key,
    value: fieldText(value),
  }));
  return {
    typedData: td,
    summary: {
      primaryType,
      verifyingContract: isWcAddress(dom.verifyingContract) ? dom.verifyingContract : null,
      domainName: typeof dom.name === "string" ? dom.name : null,
      fields,
    },
  };
}

function utf8Text(hex: string): string | null {
  try {
    const bytes =
      hex
        .slice(2)
        .match(/../g)
        ?.map((b) => Number.parseInt(b, 16)) ?? [];
    const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
    // Control characters (other than tab, newline, carriage return) mean binary, not text.
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) return null;
    }
    return text;
  } catch {
    return null;
  }
}

/**
 * Validate one session_request. `sessionChains` are the chains the session was
 * approved for; `account` is the wallet's own address.
 */
export function checkWcRequest(input: {
  method: string;
  params: unknown;
  chain: string;
  sessionChains: readonly number[];
  supportedChains: readonly number[];
  account: string;
}): WcCheck {
  const { method, params, chain, sessionChains, supportedChains, account } = input;
  if (!(WC_METHODS as readonly string[]).includes(method)) return fail("unsupported_method");
  const chainId = parseEip155Chain(chain);
  if (chainId === null || !supportedChains.includes(chainId)) return fail("unsupported_chain");
  if (!sessionChains.includes(chainId)) return fail("chain_not_in_session");
  const list = Array.isArray(params) ? params : null;
  if (!list) return fail("invalid_params");

  switch (method as WcMethod) {
    case "eth_sendTransaction": {
      const tx = parseTx(list[0], account);
      if (!tx) return fail("invalid_params");
      return {
        ok: true,
        request: { method: "eth_sendTransaction", chainId, tx, summary: decodeTxSummary(tx) },
      };
    }
    case "eth_signTypedData_v4": {
      if (!isWcAddress(list[0]) || !sameAddress(list[0], account)) return fail("wrong_account");
      const td = parseTypedData(list[1], chainId);
      if (!td) return fail("invalid_params");
      return {
        ok: true,
        request: {
          method: "eth_signTypedData_v4",
          chainId,
          typedData: td.typedData,
          summary: td.summary,
        },
      };
    }
    case "personal_sign": {
      // Sites send [message, address]; some send [address, message].
      const [first, second] = list;
      const [message, signer] =
        isWcAddress(first) && !isWcAddress(second) ? [second, first] : [first, second];
      if (!isWcAddress(signer) || !sameAddress(signer, account)) return fail("wrong_account");
      if (typeof message !== "string" || !HEX.test(message)) return fail("invalid_params");
      return {
        ok: true,
        request: {
          method: "personal_sign",
          chainId,
          message: message as `0x${string}`,
          text: utf8Text(message),
        },
      };
    }
    case "wallet_switchEthereumChain": {
      const target = (list[0] as { chainId?: unknown } | undefined)?.chainId;
      if (typeof target !== "string" || !QUANTITY.test(target)) return fail("invalid_params");
      const targetId = Number(BigInt(target));
      if (!supportedChains.includes(targetId)) return fail("unsupported_chain");
      // Switching only to a chain the user approved for this session: reporting
      // success for any other would leave the site's next request refused.
      if (!sessionChains.includes(targetId)) return fail("chain_not_in_session");
      return {
        ok: true,
        request: { method: "wallet_switchEthereumChain", chainId, target: targetId },
      };
    }
  }
}

/** Chains named by a namespace's chain list that the wallet supports. */
export function sessionChainIds(chains: readonly string[] | undefined): number[] {
  return (chains ?? []).map(parseEip155Chain).filter((c): c is number => c !== null);
}
