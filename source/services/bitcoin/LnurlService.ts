import { isValidArkAddress } from "@arkade-os/sdk";
import { bech32 } from "@scure/base";
import { decode as decodeBolt11 } from "light-bolt11-decoder";
import { bytesToHex, bytesToUtf8, sha256, utf8ToBytes } from "../../lib/crypto";
import { lnurlFetchUrl } from "../../lib/web/apiProxy";
import { log } from "../logging/LoggerService";

export type LnurlPaymentOption = {
  id: string;
  type: string;
  available: boolean;
  minSendableMsats: number | null;
  maxSendableMsats: number | null;
};

export type LnurlPayParams = {
  callback: string;
  minSendableMsats: number;
  maxSendableMsats: number;
  metadata: string;
  description: string | null;
  domain: string | null;
  commentAllowed: number;
  paymentOptions: LnurlPaymentOption[];
};

const LNURL_FETCH_SOURCE = "services/bitcoin/LnurlService.ts#fetchLnurlJson";

// Short-lived cache so a Lightning send does not re-resolve the (amount-independent)
// LNURL-pay params it already fetched on recipient entry. Keyed by the normalized
// recipient; a changed recipient is simply a different key, so a stale callback/range
// is never reused. A miss or expiry always resolves fresh — a send never breaks on it.
const LNURL_RESOLVE_CACHE_TTL_MS = 60_000;
const LNURL_RESOLVE_CACHE_MAX = 20;
const lnurlResolveCache = new Map<string, { params: LnurlPayParams; expiresAt: number }>();

type NuriFetchInit = RequestInit & {
  __nuriSource?: string;
};

// The link answered, but not as a Lightning payment link: a web page (a bank
// or shop payment QR is a plain web link too) or another LNURL kind. There is
// nothing to pay there, so this is the user's input, not a fault.
export class LnurlNotPaymentLinkError extends Error {
  constructor(host: string | null) {
    super(`Not a Lightning payment link${host ? ` (${host})` : ""}.`);
    this.name = "LnurlNotPaymentLinkError";
  }
}

export function isLnurlNotPaymentLinkError(error: unknown): error is LnurlNotPaymentLinkError {
  return (error as { name?: unknown } | null)?.name === "LnurlNotPaymentLinkError";
}

// A 2xx body that is not JSON (an HTML page): a link that is no LNURL endpoint.
const LNURL_NOT_JSON = "lnurl_not_json";

export function normalizeLightningInput(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^lightning:/i, "");
}

export function isLightningAddress(raw: string): boolean {
  if (!raw) return false;
  const value = raw.trim();
  if (!value || value.includes(" ")) return false;
  // A name@domain never carries a scheme, path or query: a WalletConnect code
  // (wc:<topic>@2?relay-protocol=...) has exactly one "@" and is not an address.
  if (/[:?&=/]/.test(value)) return false;
  const parts = value.split("@");
  return parts.length === 2 && Boolean(parts[0]) && Boolean(parts[1]);
}

export function isLnurlBech32(raw: string): boolean {
  if (!raw) return false;
  return raw.toLowerCase().startsWith("lnurl1");
}

export function isLnurlUrl(raw: string): boolean {
  if (!raw) return false;
  return /^https?:\/\//i.test(raw);
}

/** LUD-01 serves LNURL over HTTPS. HTTP is kept only for local and onion hosts. */
export function isAllowedLnurlUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".onion");
  } catch {
    return false;
  }
}

function asMsats(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parsePaymentOptions(raw: unknown): LnurlPaymentOption[] {
  if (!Array.isArray(raw)) return [];
  const options: LnurlPaymentOption[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const type = typeof record.type === "string" ? record.type.trim().toLowerCase() : "";
    if (!id || !type) continue;
    options.push({
      id,
      type,
      available: record.available !== false,
      minSendableMsats: asMsats(record.minSendable),
      maxSendableMsats: asMsats(record.maxSendable),
    });
  }
  return options;
}

/** The direct-pay option a pay request offers, if a payer can select it.
 * The wire type stays `arkade`: that is the payment-option name the callback expects. */
export function lnurlDirectPayOption(params: LnurlPayParams): LnurlPaymentOption | null {
  return (
    params.paymentOptions.find((option) => option.available && option.type === "arkade") ?? null
  );
}

function callbackUrl(callback: string, params: Record<string, string>): string {
  const url = new URL(callback);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function isLnurlPaymentInput(raw: string): boolean {
  const normalized = normalizeLightningInput(raw);
  if (!normalized) return false;
  return isLightningAddress(normalized) || isLnurlBech32(normalized) || isLnurlUrl(normalized);
}

function decodeLnurlToUrl(lnurl: string): string {
  const decoded = bech32.decode(lnurl as `${string}1${string}`, 1500);
  return bytesToUtf8(bech32.fromWords(decoded.words));
}

function parseLnurlMetadata(metadata: string): { description: string | null } {
  try {
    const parsed = JSON.parse(metadata);
    if (!Array.isArray(parsed)) return { description: null };
    const textPlain = parsed.find((entry) => Array.isArray(entry) && entry[0] === "text/plain");
    if (textPlain && typeof textPlain[1] === "string") {
      return { description: textPlain[1].trim() || null };
    }
    const longDesc = parsed.find((entry) => Array.isArray(entry) && entry[0] === "text/long-desc");
    if (longDesc && typeof longDesc[1] === "string") {
      return { description: longDesc[1].trim() || null };
    }
  } catch {}
  return { description: null };
}

function getDomainFromUrl(url: string): string | null {
  const match = url.match(/^https?:\/\/([^/]+)/i);
  return match?.[1] ? match[1] : null;
}

// The `reason` of an LNURL error body, or null when the body is not one
// (HTML error page, empty, unreadable). Capped so a hostile host cannot
// flood the log or the support dump.
async function lnurlErrorReason(response: Response): Promise<string | null> {
  try {
    const json = (await response.json()) as { status?: unknown; reason?: unknown } | null;
    if (json?.status !== "ERROR" || typeof json.reason !== "string") return null;
    const reason = json.reason.trim();
    return reason ? reason.slice(0, 200) : null;
  } catch {
    return null;
  }
}

async function fetchLnurlJson(url: string): Promise<unknown> {
  if (!isAllowedLnurlUrl(url)) {
    throw new Error("LNURL URL must be HTTPS.");
  }
  // On web this becomes the same-origin /api/lnurl forwarder — the browser must
  // not connect to arbitrary LNURL hosts itself (see lib/web/apiProxy).
  const response = await fetch(lnurlFetchUrl(url), {
    __nuriSource: LNURL_FETCH_SOURCE,
  } as NuriFetchInit);
  if (!response.ok) {
    // LUD-06 servers answer a refused callback (amount out of bounds, ...) with
    // a non-2xx status AND a {status:"ERROR", reason} body. The reason is the
    // only thing that says why, so read it before throwing (#1393).
    const reason = await lnurlErrorReason(response);
    log(
      `🌐 ERROR API_ERR grp=Network scope=LnurlService act=fetchLnurlJson status=${response.status} host=${getDomainFromUrl(url) || "unknown"}${reason ? ` reason=${reason.replace(/\s+/g, "_")}` : ""} src=services/bitcoin/LnurlService.ts#fetchLnurlJson`,
    );
    throw new Error(
      reason ? `LNURL HTTP ${response.status}: ${reason}` : `LNURL HTTP ${response.status}`,
    );
  }
  let json: { status?: unknown; reason?: unknown } | null;
  try {
    json = await response.json();
  } catch {
    log(
      `🌐 ERROR API_ERR grp=Network scope=LnurlService act=fetchLnurlJson status=not_json host=${getDomainFromUrl(url) || "unknown"} src=services/bitcoin/LnurlService.ts#fetchLnurlJson`,
    );
    throw Object.assign(
      new Error(`LNURL answer from ${getDomainFromUrl(url) || "unknown"} is not JSON`),
      {
        code: LNURL_NOT_JSON,
      },
    );
  }
  if (json?.status === "ERROR") {
    const reason = String(json?.reason || "LNURL error.");
    log(
      `🌐 ERROR API_ERR grp=Network scope=LnurlService act=fetchLnurlJson status=payload_error host=${getDomainFromUrl(url) || "unknown"} reason=${reason.replace(/\s+/g, "_")} src=services/bitcoin/LnurlService.ts#fetchLnurlJson`,
    );
    throw new Error(reason);
  }
  return json;
}

export async function resolveLnurlPayRequest(raw: string): Promise<LnurlPayParams> {
  const normalized = normalizeLightningInput(raw);
  if (!normalized) {
    throw new Error("Missing payment request.");
  }

  const cached = lnurlResolveCache.get(normalized);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      return cached.params;
    }
    lnurlResolveCache.delete(normalized);
  }

  let url: string | null = null;
  if (isLightningAddress(normalized)) {
    const [name, domain] = normalized.toLowerCase().split("@");
    url = `https://${domain}/.well-known/lnurlp/${name}`;
  } else if (isLnurlBech32(normalized)) {
    url = decodeLnurlToUrl(normalized.toLowerCase());
  } else if (isLnurlUrl(normalized)) {
    url = normalized;
  }

  if (!url) {
    throw new Error("Invalid LNURL.");
  }
  if (!isAllowedLnurlUrl(url)) {
    throw new Error("LNURL URL must be HTTPS.");
  }

  let data: Record<string, unknown> | null;
  try {
    data = (await fetchLnurlJson(url)) as Record<string, unknown> | null;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === LNURL_NOT_JSON) {
      throw new LnurlNotPaymentLinkError(getDomainFromUrl(url));
    }
    throw error;
  }
  if (data?.tag !== "payRequest") {
    throw new LnurlNotPaymentLinkError(getDomainFromUrl(url));
  }

  const minSendableMsats = Number(data?.minSendable);
  const maxSendableMsats = Number(data?.maxSendable);
  if (
    !Number.isFinite(minSendableMsats) ||
    !Number.isFinite(maxSendableMsats) ||
    maxSendableMsats <= 0 ||
    maxSendableMsats < minSendableMsats
  ) {
    throw new Error("Invalid LNURL amount range.");
  }

  const metadata = typeof data?.metadata === "string" ? data.metadata : "";
  const { description } = parseLnurlMetadata(metadata);
  const callback = typeof data?.callback === "string" ? data.callback : "";

  if (!callback) {
    throw new Error("Missing LNURL callback.");
  }

  if (!isAllowedLnurlUrl(callback)) {
    throw new Error("LNURL callback must be HTTPS.");
  }

  const commentAllowedRaw = Number(data?.commentAllowed);
  const params: LnurlPayParams = {
    callback,
    minSendableMsats,
    maxSendableMsats,
    metadata,
    description,
    domain: getDomainFromUrl(url),
    commentAllowed:
      Number.isFinite(commentAllowedRaw) && commentAllowedRaw > 0
        ? Math.trunc(commentAllowedRaw)
        : 0,
    paymentOptions: parsePaymentOptions(data?.paymentOptions),
  };

  // Evict expired entries and cap size so the cache can't grow unbounded over a
  // long session with many distinct recipients.
  const now = Date.now();
  for (const [key, entry] of lnurlResolveCache) {
    if (entry.expiresAt <= now) lnurlResolveCache.delete(key);
  }
  if (lnurlResolveCache.size >= LNURL_RESOLVE_CACHE_MAX) {
    const oldest = lnurlResolveCache.keys().next().value;
    if (oldest !== undefined) lnurlResolveCache.delete(oldest);
  }
  lnurlResolveCache.set(normalized, {
    params,
    expiresAt: now + LNURL_RESOLVE_CACHE_TTL_MS,
  });

  return params;
}

export async function requestLnurlInvoice(callback: string, amountSats: number): Promise<string> {
  if (!callback) throw new Error("Missing LNURL callback.");
  const amountMsats = Math.round(amountSats * 1000);
  if (!Number.isFinite(amountMsats) || amountMsats <= 0) {
    throw new Error("Invalid amount.");
  }
  const data = (await fetchLnurlJson(
    callbackUrl(callback, { amount: String(amountMsats) }),
  )) as Record<string, unknown> | null;
  const invoice = data?.pr ? String(data.pr) : "";
  if (!invoice) {
    throw new Error("Missing LNURL invoice.");
  }
  return invoice;
}

/** LUD-06: when the invoice carries a description hash, it must be SHA-256 of
 * the pay-request metadata. A plain description is left alone: some live
 * LNURL servers, including nuri.com, still issue those invoices. */
export function assertLnurlInvoiceMatchesMetadata(invoice: string, metadata: string): void {
  const hash = bolt11DescriptionHash(invoice);
  if (!hash) return;
  const expected = bytesToHex(sha256(utf8ToBytes(metadata)));
  if (hash !== expected) {
    throw new Error("LNURL invoice does not match the payment request.");
  }
}

function destinationFromCallback(data: Record<string, unknown> | null): string | null {
  if (!data) return null;
  if (typeof data.paymentDestinationTag === "string" && data.paymentDestinationTag.trim()) {
    // A memo this wallet cannot attach would pay the wrong account.
    return null;
  }
  const destination =
    typeof data.paymentDestination === "string" ? data.paymentDestination.trim() : "";
  if (!destination || !isValidArkAddress(destination)) return null;
  const expiresAt = Number(data.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now() / 1000) return null;
  return destination;
}

/** Ask an LNURL for a direct-pay address. Null means pay Lightning. */
export async function resolveLnurlDestination(
  raw: string,
  amountSats: number,
): Promise<string | null> {
  const params = await resolveLnurlPayRequest(raw);
  const option = lnurlDirectPayOption(params);
  if (!option) return null;
  const minMsats = option.minSendableMsats ?? params.minSendableMsats;
  const maxMsats = option.maxSendableMsats ?? params.maxSendableMsats;
  const amountMsats = Math.round(amountSats * 1000);
  if (amountMsats < minMsats || amountMsats > maxMsats) return null;
  try {
    const data = (await fetchLnurlJson(
      callbackUrl(params.callback, {
        amount: String(amountMsats),
        paymentOption: option.id,
      }),
    )) as Record<string, unknown> | null;
    // A callback that answers with an invoice stayed on Lightning.
    if (data?.pr) return null;
    return destinationFromCallback(data);
  } catch (error) {
    log(
      `🌐 LNURL direct pay unavailable host=${params.domain || "unknown"} err=${String((error as Error)?.message || error).slice(0, 120)} src=services/bitcoin/LnurlService.ts#resolveLnurlDestination`,
    );
    return null;
  }
}

function bolt11DescriptionHash(invoice: string): string | null {
  try {
    const decoded = decodeBolt11(String(invoice || "").trim().toLowerCase());
    const sections: Array<{ name?: unknown; value?: unknown }> = Array.isArray(decoded?.sections)
      ? decoded.sections
      : [];
    const value = String(
      sections.find((section) => String(section?.name || "") === "description_hash")?.value || "",
    )
      .trim()
      .toLowerCase();
    return /^[0-9a-f]{64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}
