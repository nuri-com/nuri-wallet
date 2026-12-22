// What a failed Bitcoin network read says about itself (#2156).
//
// A leaf module on purpose: callers that classify the failure (the send
// preflight, the Move sheet) are tested with BlockchainService mocked, and the
// class has to stay real there.

/** Which Esplora read failed, as a fixed token: never an address or a txid. */
export type EsploraPath =
  | "utxo"
  | "address"
  | "txs"
  | "txs-chain"
  | "tx"
  | "tx-hex"
  | "tx-status"
  | "tip-height"
  | "fees";

/** An HTTP answer that was not OK, no answer at all, or no answer in time. */
export type BitcoinNetworkErrorKind = "http" | "transport" | "timeout";

/**
 * A Bitcoin network read that got no usable answer (#2156). It names the host
 * that was actually asked last, so a read that failed over says
 * blockstream.info rather than mempool.space, and it keeps an HTTP 429 or 5xx
 * apart from a connection that never answered. The message carries no address
 * or txid, only the path token.
 */
export class BitcoinNetworkError extends Error {
  readonly kind: BitcoinNetworkErrorKind;
  readonly host: string;
  readonly path: EsploraPath;
  /** The HTTP status, 0 when nothing answered. */
  readonly httpStatus: number;
  /** The read that failed, in the shape a support line names a call. */
  readonly tool: string;
  /** Asking again may well work: no answer, too slow, a 429 or a 5xx. */
  readonly retryable: boolean;
  constructor(opts: {
    kind: BitcoinNetworkErrorKind;
    host: string;
    path: EsploraPath;
    httpStatus?: number;
    timeoutMs?: number;
    /** The host asked before this one, when the read failed over. */
    after?: string;
    cause?: unknown;
  }) {
    const status = opts.httpStatus ?? 0;
    const reason =
      opts.kind === "http"
        ? `HTTP ${status}`
        : opts.kind === "timeout"
          ? `no answer within ${opts.timeoutMs ?? 0}ms`
          : "no connection";
    const after = opts.after ? ` after ${opts.after} failed` : "";
    super(`Bitcoin network read ${opts.path} failed on ${opts.host}${after}: ${reason}`);
    this.name = "BitcoinNetworkError";
    this.kind = opts.kind;
    this.host = opts.host;
    this.path = opts.path;
    this.httpStatus = status;
    this.tool = `esplora:${opts.path}`;
    this.retryable = opts.kind !== "http" || status === 429 || status >= 500;
    if (opts.cause !== undefined) (this as { cause?: unknown }).cause = opts.cause;
  }
}

/** A Bitcoin network read that failed in a way asking again may fix. */
export function isTransientBitcoinNetworkError(error: unknown): error is BitcoinNetworkError {
  return error instanceof BitcoinNetworkError && error.retryable;
}
