import { readWithDeadline } from "../../lib/bitcoin/readWithDeadline";
// services/pricing/PriceService.ts
// Historical BTC fiat price via mempool.space REST API

import { getCacheValue, setCacheValue } from "../balance/TransactionCacheService";
import { homeCurrencyService } from "../../lib/currency/HomeCurrencyService";
import { MEMPOOL_BASE_URL } from "../../config/endpoints";
import btcSpotPriceService from "./BtcSpotPriceService";
import type { FiatCode } from "../../lib/tokens";

// Disk reads warmFromDisk keeps in flight at once.
const WARM_CONCURRENCY = 8;

// The upstream API returns HOUR-rounded prices: one hour = one price,
// whatever second the request asked for. Caching per second therefore buys
// nothing and re-fetches the same hourly price ~60x/hour (issue #2292: the
// 68 calls/minute bursts were getPriceForBatch's workers re-asking the same
// hour at slightly different row timestamps).
const HOUR_SEC = 3600;
// A past hour's price never changes, but the CURRENT hour averages the
// still-running hour and can move whenever txs arrive. Reuse it briefly
// instead of refetching on every poll; a minute of drift in the average
// moves a row's fiat figure by cents.
const CURRENT_BUCKET_TTL_MS = 60_000;

const bucketOf = (tsSec: number) => Math.floor(Math.floor(tsSec) / HOUR_SEC);
const currentBucket = () => bucketOf(Date.now() / 1000);

const PRICE_CACHE_PREFIX = "price:";
// Disk key is per hour bucket too. Per-second entries written by older
// versions are ignored (one refetch per bucket after upgrade, then done).
const getCacheKey = (currency: string, bucket: number) =>
  `${PRICE_CACHE_PREFIX}${currency.toLowerCase()}:${bucket}`;

class PriceService {
  // key: `${currency}:${hourBucket}`, value: fiat price
  private priceCache: Map<string, number> = new Map();
  private bucketFetchedAt: Map<string, number> = new Map();
  // Buckets whose stored value was fetched while that hour was still running.
  private preliminaryBuckets: Set<string> = new Set();
  private inflight: Map<string, Promise<number | null>> = new Map();
  private baseRoot = MEMPOOL_BASE_URL;

  private cacheKey(currency: string, tsSec: number): string {
    return `${currency}:${bucketOf(tsSec)}`;
  }

  /**
   * Fresh enough: memory hit, past hour immutable, current hour within TTL.
   *
   * A value fetched WHILE its hour was still running is preliminary: the hour
   * had not closed yet, so the number is not the hour's final price. Once the
   * hour closes, such a value must be refetched once before it counts as
   * immutable — otherwise a price fetched at 10:05 is served forever as the
   * 10:00 hour's price, and every later transaction in that hour inherits it.
   */
  private isFresh(key: string, bucket: number, now = Date.now()): boolean {
    if (!this.priceCache.has(key)) return false;
    if (bucket < currentBucket()) return !this.preliminaryBuckets.has(key);
    return now - (this.bucketFetchedAt.get(key) ?? 0) <= CURRENT_BUCKET_TTL_MS;
  }

  /** Get the home currency code for price lookups. */
  private homeCurrency(): string {
    return homeCurrencyService.getHomeCurrency();
  }

  getCachedPriceAt(tsSec: number, currency?: string): number | null {
    const cur = currency ?? this.homeCurrency();
    const bucket = bucketOf(tsSec);
    const k = this.cacheKey(cur, tsSec);
    if (bucket < currentBucket() && !this.isFresh(k, bucket)) return null;
    const cached = this.priceCache.get(k);
    return cached ?? null;
  }

  /**
   * Copy already persisted prices into the in-memory map, so the synchronous
   * `getCachedPriceAt` serves them on the next render. The map is empty after
   * every cold start, and before this the disk layer was only read by an
   * awaited `getPriceAt`, so a list rendered from cache showed no fiat values
   * until a refresh had priced every row again. Disk only: a timestamp with
   * nothing stored stays missing here and is left to `getPriceAt`.
   * Reads run at most `WARM_CONCURRENCY` at a time, so a long history does
   * not flood the database. Returns how many prices it added.
   */
  async warmFromDisk(timestampsSec: number[], currency?: string): Promise<number> {
    const cur = currency ?? this.homeCurrency();
    const pending = Array.from(new Set(timestampsSec.map(bucketOf))).filter(
      (bucket) => !this.priceCache.has(this.cacheKey(cur, bucket * HOUR_SEC)),
    );
    let warmed = 0;
    let next = 0;
    const worker = async () => {
      while (next < pending.length) {
        const bucket = pending[next++];
        try {
          const cached = await getCacheValue<number>(getCacheKey(cur, bucket));
          if (typeof cached !== "number" || !Number.isFinite(cached)) continue;
          const k = this.cacheKey(cur, bucket * HOUR_SEC);
          if (this.priceCache.has(k)) continue;
          this.priceCache.set(k, cached);
          // Warmed from disk: provenance is the bucket age itself, so the
          // current bucket still re-fetches on its normal TTL.
          this.bucketFetchedAt.set(k, 0);
          // Disk holds only prices written after their hour closed.
          this.preliminaryBuckets.delete(k);
          warmed += 1;
        } catch {}
      }
    };
    await Promise.all(Array.from({ length: Math.min(WARM_CONCURRENCY, pending.length) }, worker));
    return warmed;
  }

  /** @deprecated Use getCachedPriceAt */
  getCachedEURAt(tsSec: number): number | null {
    return this.getCachedPriceAt(tsSec);
  }

  async getPriceAt(tsSec: number, currency?: string): Promise<number | null> {
    const cur = currency ?? this.homeCurrency();
    const bucket = bucketOf(tsSec);
    const k = this.cacheKey(cur, tsSec);
    if (this.isFresh(k, bucket)) return this.priceCache.get(k) as number;
    const existing = this.inflight.get(k);
    if (existing) return existing;
    const task = this.fetchBucket(bucket, cur).finally(() => {
      this.inflight.delete(k);
    });
    this.inflight.set(k, task);
    return task;
  }

  private async fetchBucket(bucket: number, cur: string): Promise<number | null> {
    const k = this.cacheKey(cur, bucket * HOUR_SEC);
    // Only a PAST hour is read back from disk: it is immutable. The current
    // hour's stored value is by definition a stale average, so it is refetched
    // on the TTL instead.
    if (bucket < currentBucket()) {
      try {
        const cached = await getCacheValue<number>(getCacheKey(cur, bucket));
        if (typeof cached === "number") {
          this.priceCache.set(k, cached);
          this.bucketFetchedAt.set(k, Date.now());
          // A value read back from disk was written after its hour closed.
          this.preliminaryBuckets.delete(k);
          return cached;
        }
      } catch {}
    }
    // Ask for the bucket's epoch-hour timestamp as the canonical timestamp.
    const ts = bucket * HOUR_SEC;
    const url = `${this.baseRoot}/api/v1/historical-price?currency=${encodeURIComponent(cur)}&timestamp=${ts}`;
    try {
      const data = await readWithDeadline(2500, async (signal) => {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`mempool price error: ${res.status} ${res.statusText}`);
        return res.json();
      });
      const price =
        Array.isArray(data?.prices) && data.prices.length > 0
          ? (data.prices[0]?.[cur] ?? null)
          : null;
      if (typeof price === "number") {
        this.priceCache.set(k, price);
        this.bucketFetchedAt.set(k, Date.now());
        // Fetched while the hour was still open -> preliminary: refetch it
        // once the hour closes, and do not persist it as the hour's price.
        if (bucket >= currentBucket()) {
          this.preliminaryBuckets.add(k);
        } else {
          this.preliminaryBuckets.delete(k);
          try {
            await setCacheValue(getCacheKey(cur, bucket), price);
          } catch {}
        }
        return price;
      }
      // A null result never lands in the cache: the next demand read re-asks.
      return this.currentSpotFallback(cur, bucket);
    } catch (_e) {
      return this.currentSpotFallback(cur, bucket);
    }
  }

  private currentSpotFallback(currency: string, bucket: number): number | null {
    if (bucket < currentBucket()) return null;
    const spot = btcSpotPriceService.getCachedValid(currency as FiatCode);
    const price = spot?.price;
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
    const k = this.cacheKey(currency, bucket * HOUR_SEC);
    this.priceCache.set(k, price);
    this.bucketFetchedAt.set(k, Date.now());
    // Refetch the hour's historical price after it closes.
    this.preliminaryBuckets.add(k);
    return price;
  }

  /** @deprecated Use getPriceAt */
  async getEURAt(tsSec: number): Promise<number | null> {
    return this.getPriceAt(tsSec);
  }

  async getPriceForBatch(
    timestampsSec: number[],
    currency?: string,
    concurrency = 4,
  ): Promise<void> {
    const cur = currency ?? this.homeCurrency();
    const uniq = Array.from(new Set(timestampsSec.map(bucketOf)));
    const queue = uniq.filter(
      (bucket) => !this.isFresh(this.cacheKey(cur, bucket * HOUR_SEC), bucket),
    );
    let idx = 0;
    const worker = async () => {
      while (idx < queue.length) {
        const bucket = queue[idx++];
        await this.getPriceAt(bucket * HOUR_SEC, cur);
      }
    };
    const tasks = new Array(Math.min(concurrency, queue.length)).fill(0).map(worker);
    await Promise.all(tasks);
  }

  /** @deprecated Use getPriceForBatch */
  async getEURForBatch(timestampsSec: number[], concurrency = 4): Promise<void> {
    return this.getPriceForBatch(timestampsSec, undefined, concurrency);
  }
}

export const priceService = new PriceService();
export default priceService;
