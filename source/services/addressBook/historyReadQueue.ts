// When the wallet's history is read again (#2192). One read at a time. A
// refresh that asks for it (`force`: a payment, a bank transfer that settled)
// is never dropped: during a read it runs exactly one more read when that one
// ends, and it skips the freshness window. A passive ask (a contact or the
// history opening) reads only when the last read is older than `freshMs` or
// was incomplete. Plain logic, tested in historyReadQueue.test.ts.

/** What a read covers: every history, or the bank history alone. */
export type HistoryScope = "all" | "bank";

export type HistoryLoad = { force?: boolean; scope?: HistoryScope };

export type HistoryReadQueue = {
  /** Resolves when the read that answers this ask has ended. */
  load(ask?: HistoryLoad): Promise<void>;
  /** Drops the read in flight and any queued one (the history closed). */
  reset(): void;
};

export function createHistoryReadQueue({
  run,
  freshMs,
  now = Date.now,
  onBusy,
}: {
  /** Reads `scope`; `complete` is false when any history could not be read in full. */
  run: (scope: HistoryScope) => Promise<{ complete: boolean }>;
  freshMs: number;
  now?: () => number;
  onBusy?: (busy: boolean) => void;
}): HistoryReadQueue {
  let running: HistoryScope | null = null;
  let queued: HistoryScope | null = null;
  // Waiting on the read in flight, and on the queued one.
  let current: Array<() => void> = [];
  let next: Array<() => void> = [];
  let loadedAt = 0;
  let epoch = 0;

  const settle = (waiters: Array<() => void>) => {
    for (const resolve of waiters) resolve();
  };

  const start = (scope: HistoryScope) => {
    running = scope;
    const mine = epoch;
    onBusy?.(true);
    void run(scope)
      .catch(() => ({ complete: false }))
      .then((result) => {
        if (mine !== epoch) return;
        // Only a complete read of every history is fresh; an incomplete read
        // of any part makes the next passive ask read again.
        if (!result.complete) loadedAt = 0;
        else if (scope === "all") loadedAt = now();
        running = null;
        const done = current;
        current = [];
        if (queued) {
          const scopeNext = queued;
          queued = null;
          current = next;
          next = [];
          start(scopeNext);
        } else {
          onBusy?.(false);
        }
        settle(done);
      });
  };

  const queue = (scope: HistoryScope) => {
    queued = queued === "all" || scope === "all" ? "all" : "bank";
    return new Promise<void>((resolve) => next.push(resolve));
  };

  return {
    load(ask = {}) {
      const scope = ask.scope ?? "all";
      const stale = now() - loadedAt >= freshMs;
      if (running) {
        // The read in flight may have started before what this ask is about.
        if (ask.force) return queue(scope);
        const covered = running === "all" || scope === "bank";
        if (covered) return new Promise<void>((resolve) => current.push(resolve));
        return stale ? queue(scope) : Promise.resolve();
      }
      if (!ask.force && !stale) return Promise.resolve();
      const done = new Promise<void>((resolve) => current.push(resolve));
      start(scope);
      return done;
    },
    reset() {
      epoch += 1;
      running = null;
      queued = null;
      loadedAt = 0;
      const waiting = [...current, ...next];
      current = [];
      next = [];
      onBusy?.(false);
      settle(waiting);
    },
  };
}
