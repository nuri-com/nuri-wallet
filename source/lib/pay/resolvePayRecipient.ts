/**
 * A nuri username → the rails that can pay it.
 *
 * The directory is already public: `<username>.nuri.eth` resolves through the
 * arkade CCIP-Read gateway, which serves signed text records through an
 * offchain resolver on mainnet. Nothing here talks
 * to the arkade server directly, and nothing here needs a session: the pay page
 * is opened by strangers.
 *
 * The records are read by NAME, never enumerated. Offchain records emit no
 * onchain events, so the ENS subgraph (and therefore the ENS web app) lists none
 * of them — "0 text records" there is an indexing artefact, not an empty
 * profile. Asking for the key returns the value.
 *
 * The gateway answers only DIRECT subnames of the parent domain, so
 * `<username>.<parent>` is the only shape built here.
 */

import {
  type BaseError,
  concat,
  decodeErrorResult,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";
import { namehash, packetToBytes } from "viem/ens";
import { ENS_PARENT_DOMAIN } from "../../config/constants";
import { ENS_UNIVERSAL_RESOLVER, type RpcClient, withFallback } from "../rpc/chainRpc";

/** ENS lives on Ethereum mainnet; the resolved rails are usable anywhere. */
const ENS_CHAIN_ID = 1;

/** The keys the nuri gateway serves (`src/ArkadeEnsGateway.js`). */
const TEXT_KEYS = {
  lightningAddress: "com.nuri.lightning",
  evmAddress: "com.nuri.evm",
  arkadeAddress: "com.nuri.arkade",
  btcAddress: "com.nuri.btc",
  onchainAddress: "com.nuri.btc.onchain",
} as const;

export type PayRecipient = {
  username: string;
  /** LUD-16 address, e.g. `alice@nuri.com`. */
  lightningAddress: string | null;
  /** One address, valid on every EVM chain the recipient's account spans. */
  evmAddress: string | null;
  arkadeAddress: string | null;
  /** Bitcoin boarding address (P2TR). */
  btcAddress: string | null;
  /** Co-signed onchain wallet address (MuSig2+CSV); null for users without one. */
  onchainAddress: string | null;
};

/**
 * ENSIP-10 wildcard resolution. The gateway's resolver implements
 * `resolve(name, data)` only, so the inner `text(node, key)` call is encoded by
 * hand and the answer decoded from the wrapper — a direct `text()` call to the
 * resolver reverts.
 */
const INNER = parseAbi(["function text(bytes32,string) view returns (string)"]);
const OUTER = parseAbi(["function resolve(bytes,bytes) view returns (bytes)"]);
const MULTICALL = parseAbi(["function multicall(bytes[]) view returns (bytes[])"]);

/**
 * EIP-3668, walked by hand instead of through a library's CCIP-Read client.
 *
 * ethers' CCIP client came back with an empty body in the app's web bundle and
 * made every registered user look unpayable, so the gateway is fetched here
 * with the platform `fetch` and only the two raw `eth_call`s go to the RPC.
 *
 * This is not a shortcut past verification: the gateway's answer is handed back
 * to the resolver's own callback on-chain, which checks the signature over it.
 * An answer the resolver rejects reverts the second call and resolves nothing.
 */
const OFFCHAIN_LOOKUP = parseAbi([
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
]);

function cleaned(value: string): string | null {
  const trimmed = String(value || "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The gateway's signed answer for one offchain lookup. */
async function fetchOffchainAnswer(
  urls: readonly string[],
  sender: string,
  callData: string,
): Promise<Hex> {
  let lastError: unknown = null;
  for (const template of urls) {
    const href = template
      .replace("{sender}", sender.toLowerCase())
      .replace("{data}", callData.toLowerCase());
    try {
      const response = template.includes("{data}")
        ? await fetch(href)
        : await fetch(href, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ data: callData.toLowerCase(), sender: sender.toLowerCase() }),
          });
      const text = await response.text();
      if (!response.ok) {
        lastError = new Error(`gateway ${response.status} at ${href}: ${text.slice(0, 80)}`);
        continue;
      }
      let body: { data?: string } | null = null;
      try {
        body = JSON.parse(text) as { data?: string };
      } catch {
        // Not JSON: something between us and the gateway answered instead of it.
        lastError = new Error(`gateway answered non-JSON at ${href}: ${text.slice(0, 80)}`);
        continue;
      }
      if (typeof body?.data === "string" && body.data.startsWith("0x")) return body.data as Hex;
      lastError = new Error("gateway answered without data");
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("offchain lookup failed");
}

/**
 * One `eth_call` that follows an OffchainLookup revert to its gateway and back.
 * A call that does not revert that way is returned as-is.
 */
async function callThroughGateway(client: RpcClient, to: Hex, data: Hex): Promise<Hex> {
  try {
    return await ethCall(client, to, data);
  } catch (error) {
    const revert = (error as BaseError).walk?.(
      (e) => typeof (e as { data?: unknown }).data === "string",
    ) as { data?: Hex } | null;
    if (!revert?.data) throw error;
    let parsed: ReturnType<typeof decodeErrorResult<typeof OFFCHAIN_LOOKUP>>;
    try {
      parsed = decodeErrorResult({ abi: OFFCHAIN_LOOKUP, data: revert.data });
    } catch {
      throw error;
    }

    const [sender, urls, callData, callbackFunction, extraData] = parsed.args;
    if (sender.toLowerCase() !== to.toLowerCase()) throw error;
    const answer = await fetchOffchainAnswer(urls, sender, callData);
    const callback = concat([
      callbackFunction,
      encodeAbiParameters([{ type: "bytes" }, { type: "bytes" }], [answer as Hex, extraData]),
    ]);
    return await ethCall(client, sender, callback);
  }
}

/** A raw `eth_call`: no CCIP-Read, so an OffchainLookup revert reaches the caller. */
function ethCall(client: RpcClient, to: Hex, data: Hex): Promise<Hex> {
  return client.request({ method: "eth_call", params: [{ to, data }, "latest"] });
}

/**
 * Resolves a username to its rails, or null when the name carries none (an
 * unregistered username answers every key with an empty string).
 *
 * Asked fresh every time, never cached: a user's addresses can change, and a
 * send must go to the address their name has now.
 *
 * Throws only when every RPC is unreachable. Callers must keep "no such user"
 * (null) and "we could not check" (throw) apart: showing an outage as an unknown
 * username sends the payer away from a link that is perfectly valid.
 */
export async function resolvePayRecipient(
  username: string,
  scope: "all" | "pay-link" = "all",
): Promise<PayRecipient | null> {
  const normalized = String(username || "")
    .trim()
    .toLowerCase();
  if (!normalized) return null;

  const name = `${normalized}.${ENS_PARENT_DOMAIN}`;
  const node = namehash(name);
  const dnsName = toHex(packetToBytes(name));

  return await withFallback(
    ENS_CHAIN_ID,
    async (client) => {
      const resolver = await client.getEnsResolver({
        name,
        universalResolverAddress: ENS_UNIVERSAL_RESOLVER,
      });
      if (!resolver || resolver === zeroAddress) return null;

      const textCall = (key: string) =>
        encodeFunctionData({ abi: INNER, functionName: "text", args: [node, key] });
      const readText = (data: Hex) =>
        cleaned(decodeFunctionResult({ abi: INNER, functionName: "text", data }));
      const resolve = async (query: Hex) => {
        const wrapped = await callThroughGateway(
          client,
          resolver,
          encodeFunctionData({ abi: OUTER, functionName: "resolve", args: [dnsName, query] }),
        );
        return decodeFunctionResult({ abi: OUTER, functionName: "resolve", data: wrapped });
      };

      // A public pay link only needs three records. Ask the same resolver for
      // them together: one signed gateway round trip instead of five. Never
      // expose partial results or use the gateway response before verification.
      if (scope === "pay-link") {
        const calls = [TEXT_KEYS.evmAddress, TEXT_KEYS.btcAddress, TEXT_KEYS.lightningAddress].map(
          textCall,
        );
        const data = await resolve(
          encodeFunctionData({ abi: MULTICALL, functionName: "multicall", args: [calls] }),
        );
        const answers = decodeFunctionResult({ abi: MULTICALL, functionName: "multicall", data });
        if (answers.length !== calls.length) throw new Error("Incomplete payment addresses");
        const [evmAddress, btcAddress, lightningAddress] = answers.map(readText);
        if (!evmAddress && !btcAddress && !lightningAddress) return null;
        return {
          username: normalized,
          evmAddress,
          btcAddress,
          lightningAddress,
          arkadeAddress: null,
          onchainAddress: null,
        };
      }

      // Wallet callers also need both internal records. Keep their individual
      // lookups sequential: the gateway drops concurrent requests.
      const entries: Array<readonly [string, string | null]> = [];
      for (const [field, key] of Object.entries(TEXT_KEYS)) {
        entries.push([field, readText(await resolve(textCall(key)))]);
      }
      const rails = Object.fromEntries(entries) as Omit<PayRecipient, "username">;
      const hasAnyRail = Object.values(rails).some((value) => value !== null);
      return hasAnyRail ? { username: normalized, ...rails } : null;
    },
    scope === "pay-link" ? 10_000 : undefined,
  );
}
