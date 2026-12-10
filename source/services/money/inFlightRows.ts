// How one in-flight record reads on one screen. Every screen that shows
// pending rows (the home rails and each history list) gets its rows from
// MoneyInFlightStore through this, so a move looks the same wherever it shows.
import type { PendingWalletTransfer, WalletTransactionRow } from "../../types/wallet";
import type { MoneyInFlight, MoneyLeg, MoneyRail } from "./MoneyInFlightStore";
import { inFlightForRail } from "./MoneyInFlightStore";

/** The `screen.HomeScreen.pending*` key a row's label comes from. */
export type InFlightLabel =
  | "pendingSending"
  | "pendingReceiving"
  | "pendingToCard"
  | "pendingToWallet"
  | "pendingFromBitcoin";

export type InFlightRow = {
  key: string;
  record: MoneyInFlight;
  leg: MoneyLeg;
  direction: "out" | "in";
  label: InFlightLabel;
};

const isBtc = (rail: MoneyRail | undefined) => rail === "arkade" || rail === "onchain";
const isCard = (rail: MoneyRail | undefined) => rail === "visa" || rail === "visaUsd";

export function inFlightLabel(record: MoneyInFlight, direction: "out" | "in"): InFlightLabel {
  if (direction === "out") {
    if (isCard(record.to?.rail)) return "pendingToCard";
    if (isCard(record.from?.rail) && record.to) return "pendingToWallet";
    return "pendingSending";
  }
  if (isBtc(record.from?.rail) && !isBtc(record.to?.rail)) return "pendingFromBitcoin";
  return "pendingReceiving";
}

/** The `screen.HomeScreen.*` key that names one end of a move. */
export type InFlightSideKey = "railEuro" | "railDollar" | "railBitcoin" | "groupCardBanking";

const SIDE_KEY: Record<MoneyRail, InFlightSideKey> = {
  wallet: "railEuro",
  dollar: "railDollar",
  onchain: "railBitcoin",
  arkade: "railBitcoin",
  visa: "groupCardBanking",
  visaUsd: "groupCardBanking",
};

/**
 * Where a move goes, as the keys of both ends ("Dollar → Euro", "Euro →
 * Visa & Banking"), so a pending swap row names its real route. Null when the
 * record has no destination or both ends read the same.
 */
export function inFlightRouteKeys(
  record: MoneyInFlight,
): { from: InFlightSideKey; to: InFlightSideKey } | null {
  if (!record.from || !record.to) return null;
  const from = SIDE_KEY[record.from.rail];
  const to = SIDE_KEY[record.to.rail];
  return from === to ? null : { from, to };
}

/**
 * The title of the pending swap `orderId` among `records`, its real route
 * ("Dollar → Euro"); null when it is no record here (the caller keeps its own).
 * With `cashToCashOnly` (an arriving leg drawn as a top-up) only a euro/dollar
 * swap answers, so Bitcoin → cash keeps the generic top-up title.
 */
export function inFlightSwapTitle(
  records: readonly MoneyInFlight[],
  orderId: string,
  translate: (key: string) => string,
  cashToCashOnly = false,
): string | null {
  const id = orderId.trim().toLowerCase();
  if (!id) return null;
  const record = records.find((entry) => entry.id.trim().toLowerCase() === id);
  const route = record ? inFlightRouteKeys(record) : null;
  if (!route) return null;
  if (
    cashToCashOnly &&
    !(
      record?.from &&
      record.to &&
      CASH_RAILS.includes(record.from.rail) &&
      CASH_RAILS.includes(record.to.rail)
    )
  ) {
    return null;
  }
  return `${translate(`screen.HomeScreen.${route.from}`)} → ${translate(`screen.HomeScreen.${route.to}`)}`;
}

/** The rows `rails` draws, newest first. */
export function inFlightRowsFor(
  records: readonly MoneyInFlight[],
  rails: readonly MoneyRail[],
): InFlightRow[] {
  const rows: InFlightRow[] = [];
  for (const rail of rails) {
    for (const { record, leg, direction } of inFlightForRail(records, rail)) {
      rows.push({
        key: `inflight-${record.id}-${direction}-${rail}`,
        record,
        leg,
        direction,
        label: inFlightLabel(record, direction),
      });
    }
  }
  return rows.sort((a, b) => Date.parse(b.record.createdAt) - Date.parse(a.record.createdAt));
}

const CASH_RAILS: readonly MoneyRail[] = ["wallet", "dollar"];
const touchesCash = (record: MoneyInFlight) =>
  (record.from !== null && CASH_RAILS.includes(record.from.rail)) ||
  (record.to !== null && CASH_RAILS.includes(record.to.rail));

/**
 * The moves a history of every balance draws besides the euro and dollar
 * pending rows (#2129): every record with no euro or dollar leg, ONE row per
 * move (what leaves, or what arrives when nothing leaves), newest first.
 * Together with `inFlightAsWalletTransfers` for both cash rails this covers
 * every record, so that history and the home's spinner read the same list.
 */
export function inFlightRowsBesideCash(records: readonly MoneyInFlight[]): InFlightRow[] {
  const rows: InFlightRow[] = [];
  for (const record of records) {
    if (touchesCash(record)) continue;
    const leg = record.from ?? record.to;
    if (!leg) continue;
    const direction = record.from ? "out" : "in";
    rows.push({
      key: `inflight-${record.id}-${direction}-${leg.rail}`,
      record,
      leg,
      direction,
      label: inFlightLabel(record, direction),
    });
  }
  return rows.sort((a, b) => Date.parse(b.record.createdAt) - Date.parse(a.record.createdAt));
}

/**
 * `inFlightRowsBesideCash` minus the moves a settled history already lists
 * under the record's id: a bitcoin send by its txid, a SEPA transfer the bank
 * feed shows (even still Pending) by its transfer id. Shown once, by that row.
 * A swap in `fundedIds` (its funding transaction is listed, see
 * `fundedOrderIds`) no longer draws what left, only what is still arriving;
 * one in `settledIds` (its settlement transaction is listed) no longer draws
 * what arrives.
 */
export function inFlightRowsBesideCashUnlisted(
  records: readonly MoneyInFlight[],
  listedIds: Iterable<string | null | undefined>,
  fundedIds: Iterable<string | null | undefined> = [],
  settledIds: Iterable<string | null | undefined> = [],
): InFlightRow[] {
  const rows = inFlightRowsBesideCashUnlistedAll(records, listedIds, fundedIds);
  const settled = idSet(settledIds);
  return rows.filter((row) => !(row.direction === "in" && settled.has(idKey(row.record.id))));
}

function inFlightRowsBesideCashUnlistedAll(
  records: readonly MoneyInFlight[],
  listedIds: Iterable<string | null | undefined>,
  fundedIds: Iterable<string | null | undefined>,
): InFlightRow[] {
  const keys = (ids: Iterable<string | null | undefined>) => {
    const out = new Set<string>();
    for (const id of ids) {
      const key = String(id ?? "")
        .trim()
        .toLowerCase();
      if (key) out.add(key);
    }
    return out;
  };
  const listed = keys(listedIds);
  const funded = keys(fundedIds);
  const rows: InFlightRow[] = [];
  // A swap out of euro or dollar whose funding the cash history lists: the
  // cash row is gone (see `inFlightCashRowsOfAll`), what arrives elsewhere
  // (bitcoin, card) is drawn here.
  for (const record of records) {
    const id = record.id.trim().toLowerCase();
    const from = record.from;
    const to = record.to;
    if (!funded.has(id) || listed.has(id) || !from || !to) continue;
    if (!CASH_RAILS.includes(from.rail) || CASH_RAILS.includes(to.rail)) continue;
    rows.push({
      key: `inflight-${record.id}-in-${to.rail}`,
      record,
      leg: to,
      direction: "in",
      label: inFlightLabel(record, "in"),
    });
  }
  for (const row of inFlightRowsBesideCash(records)) {
    const id = row.record.id.trim().toLowerCase();
    if (listed.has(id)) continue;
    if (funded.has(id) && row.direction === "out") {
      const to = row.record.to;
      if (!to) continue;
      rows.push({
        key: `inflight-${row.record.id}-in-${to.rail}`,
        record: row.record,
        leg: to,
        direction: "in",
        label: inFlightLabel(row.record, "in"),
      });
      continue;
    }
    rows.push(row);
  }
  return rows.sort((a, b) => Date.parse(b.record.createdAt) - Date.parse(a.record.createdAt));
}

const txRef = (ref: string) => ref.trim().toLowerCase().replace(/^0x/, "");

/**
 * The swap orders whose funding transaction a settled history already lists.
 * A move in flight is keyed by its order id (`ord_*`), the bitcoin history by
 * txid, so a funded swap would otherwise draw twice: the history's own row for
 * the funding transaction and the pending row of the order. Pass the result to
 * `inFlightRowsBesideCashUnlisted` with the other listed ids.
 */
export function fundedOrderIds(
  legs: Iterable<[string, { orderId?: string; roles: readonly string[] }]>,
  listedTxs: Iterable<string | null | undefined>,
  role: "funding" | "settlement" = "funding",
): string[] {
  const listed = new Set<string>();
  for (const ref of listedTxs) {
    const key = txRef(String(ref ?? ""));
    if (key) listed.add(key);
  }
  const ids: string[] = [];
  for (const [hash, leg] of legs) {
    if (leg.orderId && leg.roles.includes(role) && listed.has(txRef(hash))) {
      ids.push(leg.orderId);
    }
  }
  return ids;
}

/**
 * The euro or dollar pending rows of a history of every balance (#2129): as
 * `inFlightAsWalletTransfers`, but a move between euro and dollar is one row,
 * the one that leaves; its arriving leg is not drawn a second time.
 * A swap in `fundedIds` (its funding transaction the cash history already
 * lists, see `fundedOrderIds`) no longer draws what left: that is the
 * history's own row. What it still owes the other cash rail shows there.
 * A swap in `settledIds` (its settlement transaction a history already lists,
 * `fundedOrderIds(..., "settlement")`) no longer draws what arrives either.
 */
export function inFlightCashRowsOfAll(
  records: readonly MoneyInFlight[],
  rail: "wallet" | "dollar",
  fundedIds: Iterable<string | null | undefined> = [],
  settledIds: Iterable<string | null | undefined> = [],
): PendingWalletTransfer[] {
  const funded = idSet(fundedIds);
  const settled = idSet(settledIds);
  const isFunded = (id: string | null | undefined) => funded.has(idKey(id));
  const isSettled = (id: string | null | undefined) => settled.has(idKey(id));
  const arrivingFromOtherCash = (record: MoneyInFlight) =>
    record.to?.rail === rail &&
    record.from !== null &&
    record.from.rail !== rail &&
    CASH_RAILS.includes(record.from.rail);
  return inFlightAsWalletTransfers(
    records.filter((record) => isFunded(record.id) || !arrivingFromOtherCash(record)),
    rail,
  ).filter(
    (row) =>
      !(row.orderId && row.direction === "out" && isFunded(row.orderId)) &&
      !(row.orderId && row.direction === "in" && isSettled(row.orderId)),
  );
}

const idKey = (id: string | null | undefined) =>
  String(id ?? "")
    .trim()
    .toLowerCase();

function idSet(ids: Iterable<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const id of ids) {
    const key = idKey(id);
    if (key) out.add(key);
  }
  return out;
}

/**
 * The funding transaction hashes a euro or dollar history lists: each settled
 * row keeps its hash in `meta.txHash` (its id is `chain:<hash>:<kind>`).
 */
export function cashSettledRefs(rows: readonly WalletTransactionRow[]): string[] {
  const refs: string[] = [];
  for (const row of rows) {
    if (row.meta?.txHash) refs.push(row.meta.txHash);
    for (const tx of row.transactions ?? []) if (tx?.hash) refs.push(tx.hash);
  }
  return refs;
}

/**
 * The euro or dollar history's pending entries, in the row shape that list
 * already renders. Same records as every other screen.
 */
export function inFlightAsWalletTransfers(
  records: readonly MoneyInFlight[],
  rail: "wallet" | "dollar",
): PendingWalletTransfer[] {
  return inFlightRowsFor(records, [rail]).map((row) => {
    const isOrder = row.record.kind === "swap";
    return {
      amount: row.leg.amount,
      createdAt: row.record.createdAt,
      txHash: isOrder ? null : row.record.id,
      orderId: isOrder ? row.record.id : null,
      kind: row.record.kind === "card_topup" ? "card_topup" : "wallet_transfer",
      direction: row.direction,
      fiat: rail === "dollar" ? "USD" : "EUR",
      // Incoming rows render with the arriving framing; outgoing swaps with the
      // swap one; everything else as a transfer.
      source: row.direction === "in" ? "swapkit_topup" : isOrder ? "swapkit" : "base-mainnet",
    };
  });
}
