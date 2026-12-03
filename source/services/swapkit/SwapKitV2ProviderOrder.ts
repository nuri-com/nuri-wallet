// The wallet creates its own NEAR Intents (1Click) orders (swap
// server #465, contract 2.8.0 `provider_order`). The server builds the exact
// request and binds the order it reads back; it never places a user's order and
// no provider key is involved: the request carries no credentials. It also
// tells the provider about the wallet's deposit (`send_asset.depositReport`).
// Neither call moves money.

const ORDER_TIMEOUT_MS = 20_000;
const REPORT_TIMEOUT_MS = 10_000;
const ORDER_ATTEMPTS = 3;
const ORDER_RETRY_DELAY_MS = 2_000;

export type ProviderOrderRequest = {
  provider: string;
  method: "POST";
  url: string;
  body: Record<string, unknown>;
  orderIdField: string;
};

export type ProviderDepositReport = {
  url: string;
  body: Record<string, unknown>;
  txHashField: string;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isHttpsUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** The bound provider_order request, or a reason it is malformed. */
export function parseProviderOrderRequest(request: Record<string, unknown>): ProviderOrderRequest {
  const { provider, method, url, body, orderIdField } = request;
  if (typeof provider !== "string" || !provider)
    throw new Error("provider_order names no provider");
  if (method !== "POST") throw new Error("provider_order must be a POST");
  if (!isHttpsUrl(url)) throw new Error("provider_order url must be https");
  if (!isObject(body)) throw new Error("provider_order has no request body");
  if (
    typeof orderIdField !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/.test(orderIdField)
  ) {
    throw new Error("provider_order has no valid orderIdField");
  }
  return { provider, method, url, body, orderIdField };
}

/** The value at a dot path of a JSON answer. */
export function readPath(data: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), data);
}

/** A provider's error text from its JSON answer, for the message only. */
function providerDetail(data: unknown, status: number): string {
  if (isObject(data)) {
    const error = data.error;
    const details = isObject(error) ? error.details : undefined;
    const reason =
      (isObject(details) && Array.isArray(details.errors) && details.errors.join("; ")) ||
      (isObject(error) && typeof error.message === "string" && error.message) ||
      (typeof data.message === "string" && data.message) ||
      (typeof error === "string" && error);
    if (reason) return `${status} ${reason}`;
  }
  return String(status);
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  // AbortController + setTimeout, not AbortSignal.timeout (React Native).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data: unknown = await res.json().catch((): null => null);
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/** Thrown when the provider refused the order: repeating the same request cannot help. */
export class ProviderOrderRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderOrderRefusedError";
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Send the bound request to the provider exactly as given and return the id of
 * the order it created. A refusal (4xx) is final. A network failure, 429 or 5xx
 * is tried again a few times: a repeat at worst leaves an extra unfunded order
 * that expires on its own, since nothing is ever paid to an order the server
 * did not bind.
 */
export async function createProviderOrder(
  request: ProviderOrderRequest,
  { retryDelayMs = ORDER_RETRY_DELAY_MS }: { retryDelayMs?: number } = {},
): Promise<{ providerOrderId: string }> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= ORDER_ATTEMPTS; attempt++) {
    if (attempt > 1) await wait(retryDelayMs * (attempt - 1));
    let answer: { ok: boolean; status: number; data: unknown };
    try {
      answer = await postJson(request.url, request.body, ORDER_TIMEOUT_MS);
    } catch (error) {
      lastError = error;
      continue;
    }
    const { ok, status, data } = answer;
    if (!ok) {
      const message = `${request.provider} refused the order (${providerDetail(data, status)}).`;
      if (status >= 400 && status < 500 && status !== 429)
        throw new ProviderOrderRefusedError(message);
      lastError = new Error(message);
      continue;
    }
    const id = readPath(data, request.orderIdField);
    if (typeof id !== "string" || !id.trim()) {
      throw new Error(
        `${request.provider} answered without an order id at ${request.orderIdField}.`,
      );
    }
    return { providerOrderId: id.trim() };
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`${request.provider} could not be reached to create the order.`);
}

/** The bound deposit report on a send_asset request, or null when there is none or it is malformed. */
export function parseDepositReport(request: Record<string, unknown>): ProviderDepositReport | null {
  const report = request.depositReport;
  if (!isObject(report)) return null;
  const { url, body, txHashField } = report;
  if (!isHttpsUrl(url) || !isObject(body)) return null;
  if (typeof txHashField !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(txHashField)) return null;
  return { url, body, txHashField };
}

/**
 * Tell the provider the deposit's transaction hash. Best effort: the provider
 * finds the deposit on its own too, so a failure changes nothing and is never
 * retried or surfaced.
 */
export async function reportProviderDeposit(
  report: ProviderDepositReport,
  txHash: string,
): Promise<boolean> {
  try {
    const { ok } = await postJson(
      report.url,
      { ...report.body, [report.txHashField]: txHash },
      REPORT_TIMEOUT_MS,
    );
    return ok;
  } catch {
    return false;
  }
}
