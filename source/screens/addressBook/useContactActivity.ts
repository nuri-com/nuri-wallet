// The activity a contact's page picks its rows from (#1793): the Cash (Euro
// and Dollar), Bitcoin and bank histories, read the way their own activity
// sheets read them and built into rows by the same builders, so a payment
// reads the same on the contact's page as in the activity. The page then keeps
// the rows the activity names after that contact (ActivityList `onlyContact`).
//
// Shown at once from the copies the activity sheets keep on the device, then
// each history fills in as its read answers. Read when a contact opens and kept
// while the address book is open, so browsing contacts does not read every
// history again; at most once a minute. A payment's refresh (`load({ force })`)
// always reads again, after the read in flight when there is one (#2192). The
// bank history is read again on its own when the bank account or a read
// session becomes ready, on a bank push, and after a failed read, a few times.
// Never a passkey or Face ID prompt: the bank history reads only with a read
// session already cached, and nothing here signs. A history that could not be
// read in full (no session, offline, a failed page) keeps the rows it did read,
// never reads as "no payments", and is read again on the next contact.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ActivityItem } from "../../components/ActivitySheet";
import { useHomeCurrency } from "../../lib/currency/useHomeCurrency";
import { t } from "../../lib/i18n";
import { getEthereumAddress } from "../../lib/secureKeyStorage";
import { isWirexBankReady } from "../../lib/wirex/cardState";
import type { UnifiedTransaction } from "../../services/arkade/ArkadeTransactionHistoryService";
import { getCacheValue } from "../../services/balance/TransactionCacheService";
import {
  getArkadeTransactionsCacheKey,
  getBitcoinTransactionsCacheKey,
  getBitcoinTransactionsMetaCacheKey,
  getWalletTransactionsDbCacheKey,
} from "../../services/balance/transactions/cacheKeys";
import type { AddressTx } from "../../types/bitcoin";
import { EURC_SCAN_TOKEN, USDC_SCAN_TOKEN } from "../../services/balance/transactions/onchainScan";
import { walletActivityItems } from "../../services/balance/transactions/walletActivityItems";
import { buildWalletTransactionRows } from "../../services/balance/transactions/walletHistoryRows";
import { fetchWalletTransactions } from "../../services/balance/transactions/walletTransactions";
import {
  arkadeActivityItem,
  arkadeHistoryRows,
  bitcoinListTxs,
  exitMoveActivityItem,
  onchainActivityItem,
} from "../../services/bitcoin/bitcoinActivityItems";
import { pairOwnExits } from "../../lib/bitcoin/ownExitMoves";
import {
  getBitcoinTransactions,
  type LegacyOnchainTx,
} from "../../services/bitcoin/BitcoinTransactionsService";
import { walletService } from "../../services/bitcoin/WalletService";
import { useSwapLegs } from "../../services/swapkit/swapActivity";
import { wirexAccountService } from "../../services/wirex/WirexAccountService";
import {
  WIREX_NO_READ_SESSION_ERROR,
  WIREX_READ_SESSION_MINTED_EVENT,
  wirexService,
} from "../../services/wirex/WirexService";
import { EventBus } from "../../services/events/AppEventBusService";
import { onAppForegroundEnter } from "../../services/app/ForegroundPoller";
import type { WalletTransactionRow } from "../../types/wallet";
import { homeCurrencyService } from "../../lib/currency/HomeCurrencyService";
import {
  mapWirexBankActivity,
  type WirexActivityItem,
  type WirexBankCounterparty,
} from "../../lib/wirex/cardTransactions";
import { fxRateService } from "../../services/pricing/FxRateService";
import { bitcoinSettledRefs } from "../../services/export/bitcoinRows";
import type { MoneyInFlight } from "../../services/money/MoneyInFlightStore";
import { inFlightActivityItem } from "../../services/money/inFlightActivity";
import {
  cashSettledRefs,
  fundedOrderIds,
  inFlightCashRowsOfAll,
  inFlightRowsBesideCashUnlisted,
  inFlightSwapTitle,
} from "../../services/money/inFlightRows";
import { getSwapKitV2StatusMessage } from "../../services/swapkit/SwapKitV2PendingTracker";
import {
  bankRetryDelay,
  keepKnownRows,
  keepRows,
  cachedBitcoinHistory,
  readAllPagesKept,
  seedFromCache,
  readCashHistory,
  withRailKeys,
} from "../../services/addressBook/contactActivityReads";
import {
  createHistoryReadQueue,
  type HistoryLoad,
  type HistoryReadQueue,
  type HistoryScope,
} from "../../services/addressBook/historyReadQueue";

/** A Cash history: Euro is the EUR wallet, Dollar the USD one. */
export type CashRail = "wallet" | "dollar";

export type ContactActivityHandlers = {
  /** Pay a Cash row's address again from that currency (opens the send). */
  onSendAgainCash?: (address: string, rail: CashRail) => void;
  /** Pay a bank row's counterparty again (opens the bank transfer). */
  onSendAgainBank?: (counterparty: WirexBankCounterparty) => void;
  /**
   * The wallet's own history (#2129): money in flight, from the same list the
   * home's in-progress spinner reads, drawn as pending rows. A contact's page
   * passes none: a move in flight is no payment with a contact.
   */
  inFlight?: readonly MoneyInFlight[];
  /** Opens a pending swap's live detail (only with `inFlight`). */
  onOpenOrder?: (orderId: string) => void;
};

type Read = {
  evm: string | null;
  euro: WalletTransactionRow[];
  dollar: WalletTransactionRow[];
  bitcoin: {
    arkade: UnifiedTransaction[];
    onchain: LegacyOnchainTx[];
    boarding: string;
    musig2: string;
  } | null;
  bank: ActivityItem[];
  /** The Cash or Bitcoin histories could not be read in full. */
  failed: boolean;
  /** The bank history could not be read in full. */
  bankFailed: boolean;
  /** Why the bank history could not be read (null when it could). */
  bankReadError: unknown | null;
};

const EMPTY: Read = {
  evm: null,
  euro: [],
  dollar: [],
  bitcoin: null,
  bank: [],
  failed: false,
  bankFailed: false,
  bankReadError: null,
};
const FRESH_MS = 60_000;

async function readCash(fiat: "EUR" | "USD") {
  const evm = await getEthereumAddress();
  if (!evm) return { evm: null, rows: [] as WalletTransactionRow[], failed: false };
  const token = fiat === "USD" ? USDC_SCAN_TOKEN : EURC_SCAN_TOKEN;
  const read = await readCashHistory((strict) =>
    fetchWalletTransactions({ primaryAddress: evm, address: evm, token, strict }),
  );
  return { evm, rows: read.rows, failed: !read.complete };
}

async function readBitcoin() {
  const snapshot = walletService.getAddressSnapshot();
  const boarding = snapshot.currentAddress.trim();
  const musig2 = snapshot.musig2Address.trim();
  if (!boarding && !musig2) return { data: null, failed: true };
  // Same choice the Bitcoin activity makes: only the newest page once a full
  // history is cached, so a contact's page costs no full read.
  const fullCached = await getCacheValue<boolean>(
    getBitcoinTransactionsMetaCacheKey(boarding),
  ).catch((): null => null);
  const result = await getBitcoinTransactions({
    address: boarding,
    legacyMode: fullCached === true ? "head" : "full",
    prefetchFiatPrices: true,
  });
  return {
    data: {
      arkade: arkadeHistoryRows(result.rows),
      onchain: result.legacyFiltered,
      boarding,
      musig2,
    },
    failed: Boolean(result.error),
  };
}

/**
 * The copies the Cash and Bitcoin activity sheets keep on the device, read in
 * a moment: what the page shows while the histories are read again.
 */
async function readCached(): Promise<Partial<Read>> {
  const out: Partial<Read> = {};
  const evm = await getEthereumAddress().catch((): null => null);
  if (evm) {
    const cash = (token: typeof EURC_SCAN_TOKEN) =>
      getCacheValue<WalletTransactionRow[]>(
        getWalletTransactionsDbCacheKey(evm, undefined, evm, token.fiatCode),
      )
        .then((rows) => (Array.isArray(rows) ? rows.filter(Boolean) : []))
        .catch((): WalletTransactionRow[] => []);
    const [euro, dollar] = await Promise.all([cash(EURC_SCAN_TOKEN), cash(USDC_SCAN_TOKEN)]);
    Object.assign(out, { evm, euro, dollar });
  }
  const snapshot = walletService.getAddressSnapshot();
  const boarding = snapshot.currentAddress.trim();
  const musig2 = snapshot.musig2Address.trim();
  if (boarding || musig2) {
    out.bitcoin = await cachedBitcoinHistory({
      boarding,
      musig2,
      arkade: (key) => getCacheValue<UnifiedTransaction[]>(getArkadeTransactionsCacheKey(key)),
      onchain: (key) => getCacheValue<AddressTx[]>(getBitcoinTransactionsCacheKey(key)),
    });
  }
  return out;
}

/**
 * Wirex's activity feed takes at most 50 rows a page — a bigger page is refused
 * upstream with a 400, which is what emptied the bank feed (#2291). The bank
 * routes clamp to the same number, so the page size the server answers with is
 * this one.
 */
const BANK_PAGE_SIZE = 50;

/** One bank read: the rows, whether the read was complete, and why not. */
type BankRead = {
  rows: ActivityItem[];
  failed: boolean;
  retry: boolean;
  /** What went wrong (null when nothing did). */
  error: unknown | null;
};

/**
 * Every page of the bank history, with the read session already cached only:
 * opening a contact never asks for Face ID. No session, or a page that fails,
 * keeps what was read and says the history is incomplete. `retry` says a
 * later try may succeed on its own; an account still loading, or no session,
 * is read again when it is ready instead.
 */
async function readBank(
  onSendAgain?: (counterparty: WirexBankCounterparty) => void,
): Promise<BankRead> {
  const account = wirexAccountService.getSnapshot();
  // Still loading, or its last read failed: nothing is known about the account.
  if (account.loading || (account.error !== null && account.error !== "no_wallet")) {
    return { rows: [], failed: true, retry: false, error: null };
  }
  const wallet = account.wallet;
  if (!wallet || !account.isApproved || !isWirexBankReady(account)) {
    return { rows: [], failed: false, retry: false, error: null };
  }
  const read = await readAllPagesKept<WirexActivityItem>(
    (page) =>
      wirexService.getBankTransactions(wallet, page, {
        pageSize: BANK_PAGE_SIZE,
        cachedSessionOnly: true,
      }),
    BANK_PAGE_SIZE,
  );
  const rates = await fxRateService.getRates().catch((): undefined => undefined);
  const rows = mapWirexBankActivity(
    read.rows,
    rates,
    onSendAgain,
    homeCurrencyService.getHomeCurrency(),
  );
  const noSession =
    read.error instanceof Error && read.error.message === WIREX_NO_READ_SESSION_ERROR;
  return {
    rows,
    failed: !read.complete,
    retry: !read.complete && !noSession,
    // What went wrong, so the page can say "could not load" instead of showing
    // an empty list as if there were no payments (#2291).
    error: read.error ?? null,
  };
}

/** What the bank history's next read depends on: it reads again when this changes. */
function bankReadiness(): string {
  const account = wirexAccountService.getSnapshot();
  if (account.loading) return "loading";
  return [
    account.error ?? "",
    account.wallet ?? "",
    account.isApproved ? 1 : 0,
    isWirexBankReady(account) ? 1 : 0,
  ].join(":");
}

/**
 * Every row a contact's page can pick from, kept while `active` (the address
 * book is open). `load()` reads when the rows are older than a minute or were
 * not read in full; call it when a contact opens (`contactOpen`).
 * `load({ force: true })` always reads again (a payment moved money).
 */
export function useContactActivity(
  active: boolean,
  contactOpen: boolean,
  handlers: ContactActivityHandlers,
) {
  const [read, setRead] = useState<Read>(EMPTY);
  const [loading, setLoading] = useState(false);
  // Which read owns the state: closing the address book drops a read in flight.
  const generation = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  // A failed bank read is tried again a few times (BANK_RETRY_MS).
  const bankRetry = useRef<{ attempt: number; timer: ReturnType<typeof setTimeout> | null }>({
    attempt: 0,
    timer: null,
  });
  const queueRef = useRef<HistoryReadQueue | null>(null);

  const clearBankRetry = useCallback(() => {
    const retry = bankRetry.current;
    if (retry.timer) clearTimeout(retry.timer);
    retry.timer = null;
  }, []);

  // Rows show at once from the copies the activity sheets keep on the device,
  // then each history replaces its own rows as its read answers: the page never
  // waits for the slowest history.
  const run = useCallback(
    async (scope: HistoryScope): Promise<{ complete: boolean }> => {
      const gen = generation.current;
      const current = () => gen === generation.current;
      const update = (change: (prev: Read) => Read) => {
        if (current()) setRead(change);
      };
      let incomplete = false;
      let bankIncomplete = false;
      let bankError: unknown | null = null;
      const settle = <T>(promise: Promise<T>, apply: (value: T) => void) =>
        promise.then(apply, () => {
          incomplete = true;
        });
      const bank = settle(
        readBank((counterparty) => handlersRef.current.onSendAgainBank?.(counterparty)).catch(
          (): BankRead => ({ rows: [], failed: true, retry: true, error: null }),
        ),
        (r) => {
          bankIncomplete = r.failed;
          bankError = r.failed ? (r.error ?? null) : null;
          // A page that failed keeps the bank rows already known.
          update((prev) => ({
            ...prev,
            bank: keepKnownRows(prev.bank, r.rows, !r.failed),
            bankReadError: bankError,
          }));
          if (!current()) return;
          const retry = bankRetry.current;
          if (!r.failed) {
            retry.attempt = 0;
            clearBankRetry();
            return;
          }
          if (!r.retry || retry.timer) return;
          const wait = bankRetryDelay(retry.attempt);
          if (wait === null) return;
          retry.attempt += 1;
          retry.timer = setTimeout(() => {
            retry.timer = null;
            if (current()) void queueRef.current?.load({ force: true, scope: "bank" });
          }, wait);
        },
      );
      if (scope === "bank") {
        await bank;
        if (current())
          update((prev) => ({
            ...prev,
            bankFailed: bankIncomplete,
            bankReadError: bankError,
          }));
        return { complete: !bankIncomplete };
      }
      // The device copy only fills a history this open has not read yet: rows
      // an earlier contact's read found are newer than it and stay.
      const cached = await readCached().catch((): Partial<Read> => ({}));
      update((prev) => seedFromCache(prev, cached));
      await Promise.all([
        settle(readCash("EUR"), (r) => {
          incomplete ||= r.failed;
          update((prev) => ({
            ...prev,
            evm: r.evm ?? prev.evm,
            euro: keepRows(prev.euro, r.rows, !r.failed),
          }));
        }),
        settle(readCash("USD"), (r) => {
          incomplete ||= r.failed;
          update((prev) => ({
            ...prev,
            evm: r.evm ?? prev.evm,
            dollar: keepRows(prev.dollar, r.rows, !r.failed),
          }));
        }),
        settle(readBitcoin(), (r) => {
          incomplete ||= r.failed;
          const data = r.data;
          if (!data) return;
          update((prev) => ({
            ...prev,
            bitcoin: {
              ...data,
              arkade: keepRows(prev.bitcoin?.arkade ?? [], data.arkade, !r.failed),
              onchain: keepRows(prev.bitcoin?.onchain ?? [], data.onchain, !r.failed),
            },
          }));
        }),
        bank,
      ]);
      update((prev) => ({
        ...prev,
        failed: incomplete,
        bankFailed: bankIncomplete,
        bankReadError: bankError,
      }));
      // An incomplete read is not kept as fresh: the next contact reads again.
      return { complete: !incomplete && !bankIncomplete };
    },
    [clearBankRetry],
  );

  if (!queueRef.current) {
    queueRef.current = createHistoryReadQueue({
      run: (scope) => run(scope),
      freshMs: FRESH_MS,
      onBusy: (busy) => {
        if (activeRef.current || !busy) setLoading(busy);
      },
    });
  }

  useEffect(() => {
    if (active) return;
    generation.current++;
    queueRef.current?.reset();
    clearBankRetry();
    bankRetry.current.attempt = 0;
    setRead(EMPTY);
    setLoading(false);
  }, [active, clearBankRetry]);

  // Stable: one queue answers every caller, so an ask is never lost to a
  // callback that went stale.
  const load = useCallback((ask: HistoryLoad = {}): Promise<void> => {
    if (!activeRef.current) return Promise.resolve();
    // Something new asked for it: the failed-read retries start over.
    if (ask.force) bankRetry.current.attempt = 0;
    return queueRef.current?.load(ask) ?? Promise.resolve();
  }, []);

  // The bank history reads again on its own when what it needs changes: the
  // account finished loading or became ready, a read session was minted
  // elsewhere (never here), or a bank push arrived. Coming back to the app
  // reads whatever is stale or incomplete.
  const watching = active && contactOpen;
  useEffect(() => {
    if (!watching) return;
    const bank = (): void => {
      void load({ force: true, scope: "bank" });
    };
    let readiness = bankReadiness();
    const offAccount = wirexAccountService.subscribe(() => {
      const next = bankReadiness();
      if (next === readiness) return;
      readiness = next;
      if (next !== "loading") bank();
    });
    const offs = [
      offAccount,
      EventBus.on(WIREX_READ_SESSION_MINTED_EVENT, bank),
      EventBus.on("card:refresh", bank),
      onAppForegroundEnter(() => {
        void load();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [watching, load]);

  const inFlight = handlers.inFlight;
  // Swaps in flight the legs must name to match their funding transaction; a
  // new bitcoin row (or the history loading after unlock) reads the legs again.
  const swapOrderIds = useMemo(
    () => (inFlight ?? []).filter((record) => record.kind === "swap").map((record) => record.id),
    [inFlight],
  );
  const bitcoinRowsKey = `${read.bitcoin?.arkade.length ?? 0}:${read.bitcoin?.onchain.length ?? 0}:${read.euro.length}:${read.dollar.length}`;
  const swapLegs = useSwapLegs(active && contactOpen, swapOrderIds, bitcoinRowsKey);
  const homeSym = useHomeCurrency();
  const items = useMemo(() => {
    const openOrder = (orderId: string) => handlersRef.current.onOpenOrder?.(orderId);
    // Swaps out of euro or dollar whose funding transaction a cash history
    // lists: drawn once, by that row, plus what they still owe.
    const cashRefs = [...cashSettledRefs(read.euro), ...cashSettledRefs(read.dollar)];
    const cashFunded = fundedOrderIds(swapLegs, cashRefs);
    // A swap whose settlement a history already lists: what arrives is that row.
    const bitcoinListed = bitcoinSettledRefs(
      read.bitcoin?.arkade ?? [],
      read.bitcoin?.onchain ?? [],
    );
    const settled = fundedOrderIds(swapLegs, [...cashRefs, ...bitcoinListed], "settlement");
    // Keys name the currency: a Euro and a Dollar leg of one transaction are two rows.
    const cash = (rows: WalletTransactionRow[], rail: CashRail) =>
      withRailKeys(
        walletActivityItems(
          // The euro and dollar histories' own pending rows; one the settled
          // history already lists is dropped there (no duplicate).
          buildWalletTransactionRows(
            rows,
            inFlight ? inFlightCashRowsOfAll(inFlight, rail, cashFunded, settled) : [],
            0,
          ),
          {
            primaryAddress: read.evm,
            address: read.evm,
            swapLegs,
            // A swap in progress is no payment with a contact: its rows never show there.
            onOpenOrder: inFlight ? openOrder : () => {},
            pendingSwapTitle: (orderId, arrival) =>
              inFlight ? inFlightSwapTitle(inFlight, orderId, t, arrival) : null,
            onSendAgain: (address) => handlersRef.current.onSendAgainCash?.(address, rail),
          },
        ),
        rail,
      );
    const list: ActivityItem[] = [...cash(read.euro, "wallet"), ...cash(read.dollar, "dollar")];
    const btc = read.bitcoin;
    if (btc) {
      const own = [btc.boarding, btc.musig2].filter(Boolean).map((a) => a.toLowerCase());
      const railAddresses = new Set(own);
      const listed = bitcoinListTxs({
        txs: btc.onchain,
        rail: "bitcoin",
        railAddresses,
        ownAddresses: own,
        address: btc.boarding,
        boardingDepositTxids: btc.arkade
          .filter((row) => row.boarding && row.boardingTxid)
          .map((row) => String(row.boardingTxid)),
      });
      // A Lightning to Onchain move is one entry, not a send and a receipt (#2124).
      const paired = pairOwnExits(btc.arkade, listed, own);
      for (const move of paired.moves) list.push(exitMoveActivityItem(move, { homeSym, swapLegs }));
      for (const atx of paired.arkade) list.push(arkadeActivityItem(atx, { homeSym, swapLegs }));
      for (const entry of paired.onchain) {
        list.push(onchainActivityItem(entry, { homeSym, swapLegs, railAddresses }));
      }
    }
    if (inFlight) {
      // Every other move in flight (bitcoin, card, a send out of the app), one
      // row per move. A send the bitcoin history already lists is shown once,
      // by that row; so is a SEPA transfer the bank feed lists (even Pending).
      // A swap whose funding transaction the bitcoin history lists draws only
      // what is still arriving; a payout to euro/dollar is the cash row above.
      const listed = [...bitcoinListed, ...read.bank.map((item) => item.key)];
      const funded = [...fundedOrderIds(swapLegs, bitcoinListed), ...cashFunded];
      for (const row of inFlightRowsBesideCashUnlisted(inFlight, listed, funded, settled)) {
        list.push(
          inFlightActivityItem(row, {
            statusText: getSwapKitV2StatusMessage(row.record.id),
            onOpenOrder: openOrder,
          }),
        );
      }
    }
    return list.concat(read.bank);
  }, [read, swapLegs, homeSym, inFlight]);

  return {
    items,
    loading,
    failed: read.failed || read.bankFailed,
    // The bank history could not be read: the page says so instead of showing an
    // empty list as if the contact had no payments (#2291).
    bankError:
      read.bankFailed && read.bankReadError ? t("common.bankTransactionsLoadFailed") : null,
    load,
  };
}
