// services/send/recentRecipients.ts
// The recipient step's recent lists, newest first, kept on this device only
// and removed on every logout and reset (clearRecentRecipients, called by
// both):
// - the rows picked most recently: row keys (a contact's random id plus what
//   the row pays), never an address or a name;
// - the New recipient types picked most recently ("bank", "mobile", ...), so
//   that menu shows the ones in use on top (#1874).
//
// Every storage step runs in ONE queue, and a clear starts a new epoch: a pick
// still reading or writing when the user logs out finishes (or is dropped)
// BEFORE the clear removes the keys, and nothing from the old epoch may refill
// a cache or the store afterwards. The clear is therefore always last.
import AsyncStorage from "@react-native-async-storage/async-storage";

import { rememberRecentRecipient } from "../../lib/send/recipientRows";

export const RECENT_RECIPIENTS_STORAGE_KEY = "@nuri:recent_recipients:v2";
export const RECENT_NEW_KINDS_STORAGE_KEY = "@nuri:recent_new_recipient_kinds:v1";
/** The first release stored bank and card keys with the IBAN or card number in them: removed, never read. */
export const LEGACY_RECENT_RECIPIENTS_STORAGE_KEY = "@nuri:recent_recipients:v1";

const cache = new Map<string, string[]>();
let epoch = 0;
let queue: Promise<void> = Promise.resolve();
let legacyPurged = false;

function queued<T>(step: () => Promise<T>): Promise<T> {
  const run = queue.then(step);
  queue = run.then(
    (): void => undefined,
    (): void => undefined,
  );
  return run;
}

// Once per process, before the first read: the legacy list goes.
async function purgeLegacy(): Promise<void> {
  if (legacyPurged) return;
  try {
    await AsyncStorage.removeItem(LEGACY_RECENT_RECIPIENTS_STORAGE_KEY);
    legacyPurged = true;
  } catch {}
}

async function readStored(storageKey: string): Promise<string[]> {
  await purgeLegacy();
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function load(storageKey: string): Promise<string[]> {
  const hit = cache.get(storageKey);
  if (hit) return Promise.resolve(hit);
  const mine = epoch;
  return queued(async () => {
    const warm = cache.get(storageKey);
    if (warm && mine === epoch) return warm;
    const list = await readStored(storageKey);
    // A clear ran meanwhile: this read belongs to the session that ended.
    if (mine !== epoch) return [];
    cache.set(storageKey, list);
    return list;
  });
}

function remember(storageKey: string, key: string): Promise<void> {
  const mine = epoch;
  return queued(async () => {
    if (mine !== epoch) return;
    const current = cache.get(storageKey) ?? (await readStored(storageKey));
    if (mine !== epoch) return;
    const next = rememberRecentRecipient(current, key);
    cache.set(storageKey, next);
    try {
      await AsyncStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}
  });
}

/** The recent row keys, newest first. Empty when nothing is stored or it cannot be read. */
export function loadRecentRecipients(): Promise<string[]> {
  return load(RECENT_RECIPIENTS_STORAGE_KEY);
}

/** Remember a pick. Best effort: a failed write only loses the ordering. */
export function rememberRecentRecipientKey(key: string): Promise<void> {
  return remember(RECENT_RECIPIENTS_STORAGE_KEY, key);
}

/** The New recipient types picked, newest first. Empty when nothing is stored or it cannot be read. */
export function loadRecentNewKinds(): Promise<string[]> {
  return load(RECENT_NEW_KINDS_STORAGE_KEY);
}

/** Remember a New recipient type. Best effort: a failed write only loses the ordering. */
export function rememberRecentNewKind(kind: string): Promise<void> {
  return remember(RECENT_NEW_KINDS_STORAGE_KEY, kind);
}

/**
 * Logout and reset: the stored lists and the caches go, so the next session
 * (another account, or the same one restored) starts with no recent lists.
 * Waits for every earlier step, then removes the keys last. Throws when a
 * stored copy could not be removed; callers log and go on.
 */
export async function clearRecentRecipients(): Promise<void> {
  epoch += 1;
  cache.clear();
  await queued(async () => {
    await AsyncStorage.removeItem(LEGACY_RECENT_RECIPIENTS_STORAGE_KEY);
    await AsyncStorage.removeItem(RECENT_RECIPIENTS_STORAGE_KEY);
    await AsyncStorage.removeItem(RECENT_NEW_KINDS_STORAGE_KEY);
  });
  cache.clear();
}
