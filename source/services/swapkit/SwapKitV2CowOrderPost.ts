// The wallet posts its own signed CoW order (swap server #463, contract 2.7.0
// `postOrder`). The server builds the order and tracks it by its UID, but never
// relays a user's order to CoW: once the order is signed, this posts exactly
// that order, with the appData JSON its hash commits to, to CoW's orderbook.
import { encodePacked, getAddress, hashTypedData, recoverTypedDataAddress } from "viem";

/** CoW's API path segment for each chain it serves. */
const COW_API_SEGMENT: Record<number, string> = {
  1: "mainnet",
  100: "xdai",
  8453: "base",
  42161: "arbitrum_one",
};
const COW_API = "https://api.cow.fi";
const ORDER_FIELDS = [
  "sellToken",
  "buyToken",
  "receiver",
  "sellAmount",
  "buyAmount",
  "validTo",
  "appData",
  "feeAmount",
  "kind",
  "partiallyFillable",
  "sellTokenBalance",
  "buyTokenBalance",
] as const;
const POST_TIMEOUT_MS = 20_000;
const ALLOWANCE_RETRY_DELAY_MS = 3_000;
const ATTEMPTS = 3;

export type CowSigningScheme = "eip712" | "eip1271" | "presign";

type CowOrderRequest = {
  domain?: unknown;
  types?: unknown;
  primaryType?: unknown;
  message?: unknown;
  appData?: unknown;
  verificationMethods?: unknown;
  postOrder?: unknown;
};

/** True when the server asks the wallet to post this signed CoW order itself. */
export function wantsCowOrderPost(request: CowOrderRequest): boolean {
  const post = request.postOrder;
  return !!post && typeof post === "object";
}

type TypedDataArgs = Parameters<typeof hashTypedData>[0];

function typedData(request: CowOrderRequest): TypedDataArgs {
  return {
    domain: request.domain,
    types: request.types,
    primaryType: request.primaryType,
    message: request.message,
  } as TypedDataArgs;
}

/** The UID CoW files the order under: orderDigest | owner | validTo. */
export function cowOrderUid(request: CowOrderRequest, owner: string): `0x${string}` {
  const message = (request.message ?? {}) as Record<string, unknown>;
  return encodePacked(
    ["bytes32", "address", "uint32"],
    [hashTypedData(typedData(request)), getAddress(owner), Number(message.validTo)],
  );
}

/** eip712 when the signature recovers to the owner, otherwise a contract signature. */
export async function cowSigningScheme(
  request: CowOrderRequest,
  signature: `0x${string}`,
  owner: string,
): Promise<CowSigningScheme> {
  if (/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    const recovered = await recoverTypedDataAddress({ ...typedData(request), signature }).catch(
      (): null => null,
    );
    if (recovered && getAddress(recovered) === getAddress(owner)) return "eip712";
  }
  return "eip1271";
}

/** The exact POST /orders body for this signed order (contract 2.7.0 postOrder). */
export function cowOrderBody(
  request: CowOrderRequest,
  { signature, owner, scheme }: { signature: string; owner: string; scheme: CowSigningScheme },
): Record<string, unknown> {
  const message = (request.message ?? {}) as Record<string, unknown>;
  const post = (request.postOrder ?? {}) as { quoteId?: unknown };
  const order = Object.fromEntries(ORDER_FIELDS.map((field) => [field, message[field]]));
  // A Safe's order is quoted as a pre-sign; posted with a contract signature
  // instead, it goes without that quote, as the contract says.
  const methods = Array.isArray(request.verificationMethods) ? request.verificationMethods : [];
  const dropQuote = scheme === "eip1271" && methods.includes("presign");
  const quoteId = typeof post.quoteId === "number" && !dropQuote ? post.quoteId : null;
  const appData = typeof request.appData === "string" && request.appData ? request.appData : null;
  return {
    ...order,
    signingScheme: scheme,
    signature: scheme === "presign" ? "0x" : signature,
    from: getAddress(owner),
    ...(quoteId != null ? { quoteId } : {}),
    ...(appData ? { appData, appDataHash: message.appData } : {}),
  };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function postOnce(
  url: string,
  body: string,
): Promise<{ status: number; ok: boolean; data: unknown }> {
  // AbortController + setTimeout, not AbortSignal.timeout (React Native).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: controller.signal,
    });
    const data: unknown = await res.json().catch((): null => null);
    return { status: res.status, ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST the signed order to CoW. An order CoW already holds (DuplicatedOrder:
 * a retry after the app was closed mid-step) counts as posted. Only CoW's
 * brief "allowance to VaultRelayer" rejection right after an approval is
 * retried, with the same body; every other refusal is thrown.
 */
export async function postCowOrder(
  request: CowOrderRequest,
  { signature, owner, scheme }: { signature: string; owner: string; scheme: CowSigningScheme },
): Promise<{ uid: `0x${string}`; duplicate: boolean }> {
  const domain = (request.domain ?? {}) as Record<string, unknown>;
  const segment = COW_API_SEGMENT[Number(domain.chainId)];
  if (!segment) throw new Error(`CoW does not serve chain ${String(domain.chainId)}.`);
  const uid = cowOrderUid(request, owner);
  const url = `${COW_API}/${segment}/api/v1/orders`;
  const body = JSON.stringify(cowOrderBody(request, { signature, owner, scheme }));
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { status, ok, data } = await postOnce(url, body);
    if (ok && typeof data === "string") {
      if (data.toLowerCase() !== uid.toLowerCase()) {
        throw new Error(`CoW filed the order as ${data}, expected ${uid}.`);
      }
      return { uid, duplicate: false };
    }
    const error = (data ?? {}) as { errorType?: unknown; description?: unknown };
    if (status === 400 && error.errorType === "DuplicatedOrder") return { uid, duplicate: true };
    const detail = String(error.description || error.errorType || "invalid response");
    if (attempt < ATTEMPTS && status === 400 && /allowance to VaultRelayer/i.test(detail)) {
      await wait(ALLOWANCE_RETRY_DELAY_MS);
      continue;
    }
    throw new Error(`CoW refused the order (${status} ${detail}).`);
  }
  throw new Error("CoW kept refusing the order for a missing allowance.");
}
