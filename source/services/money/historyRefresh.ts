// The wallet's history hears about every money move (#2192).
//
// `transactions:refresh` makes every open history read again. A move that
// just went out is often not listed yet, so it is said twice: now and once the
// feeds have caught up.
//
// A finished bank transfer is the one move whose pending row must not leave
// before its history row arrives: the in-flight watcher waits on the home
// history's bank read (`rereadHistoryBank`) before it retires the record.
import { EventBus } from "../events/AppEventBusService";

const FEED_CATCH_UP_MS = 4_000;
/** Longest the watcher waits on the history before it retires the record anyway. */
const BANK_REREAD_WAIT_MS = 15_000;

/** Every history reads again, now and after the feeds caught up. */
export function emitTransactionsRefresh(): void {
  try {
    EventBus.emit("transactions:refresh");
  } catch {}
  setTimeout(() => {
    try {
      EventBus.emit("transactions:refresh");
    } catch {}
  }, FEED_CATCH_UP_MS);
}

type BankReread = () => Promise<void>;
let reread: BankReread | null = null;

/** The home history registers its bank read; returns the unregister. */
export function setHistoryBankReread(fn: BankReread): () => void {
  reread = fn;
  return () => {
    if (reread === fn) reread = null;
  };
}

/**
 * Has the history read the bank again, and waits for it (bounded). No history
 * mounted: nothing to wait for. Never throws.
 */
export async function rereadHistoryBank(waitMs = BANK_REREAD_WAIT_MS): Promise<void> {
  const fn = reread;
  if (!fn) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      fn().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
