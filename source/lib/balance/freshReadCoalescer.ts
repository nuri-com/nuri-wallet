// One balance read at a time, without handing a stale answer to a caller that
// asked for a fresh one.
//
// Joining the read already in flight is right for a poll and wrong after a
// payment: that read started before the money moved, so joining it returns the
// balance from before. A fresh request therefore invalidates the read in
// flight: once it settles, exactly one follow-up read runs and every fresh
// caller that arrived in the meantime gets that follow-up's result. Reads never
// overlap, so a slow older answer still cannot land after a newer one.
//
// Kept import-free so it is unit-testable without the stores that use it.

export type FreshReadCoalescer<T> = {
  /**
   * Join the read in flight or start one. `fresh` refuses a read that started
   * before this call and waits for one that starts after it instead.
   */
  run(read: () => Promise<T>, fresh: boolean): Promise<T>;
  /** What a caller would wait on right now, or null when idle. */
  current(): Promise<T> | null;
  /** Session teardown: forget the read in flight and any follow-up queued on it. */
  reset(): void;
};

const ignore = () => {};

export function createFreshReadCoalescer<T>(): FreshReadCoalescer<T> {
  let inFlight: Promise<T> | null = null;
  let followUp: Promise<T> | null = null;
  let epoch = 0;

  const start = (read: () => Promise<T>): Promise<T> => {
    // Started synchronously, like a direct call: callers capture state (a
    // session generation) before their first await.
    const run: Promise<T> = (async () => read())().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };

  return {
    run(read, fresh) {
      if (!inFlight) return start(read);
      if (!fresh) return inFlight;
      // A follow-up that has not started yet starts after this call, so it
      // already answers it.
      if (followUp) return followUp;
      const prior = inFlight;
      const queuedAt = epoch;
      const next: Promise<T> = prior.then(ignore, ignore).then(() => {
        if (followUp === next) followUp = null;
        // A reset in between: the follow-up belonged to the previous session.
        if (epoch !== queuedAt) return prior;
        // A read someone started after the prior one settled is just as fresh.
        return inFlight ?? start(read);
      });
      followUp = next;
      return next;
    },
    current() {
      return followUp ?? inFlight;
    },
    reset() {
      inFlight = null;
      followUp = null;
      epoch += 1;
    },
  };
}
