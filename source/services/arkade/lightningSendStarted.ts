import { SwapKitV2OrderStore } from "../swapkit/SwapKitV2OrderStore";
import {
  getArkadeLightningSendOwnerKey,
  hasArkadeLightningSendFor,
  listArkadeLightningSends,
} from "./internal/lightningSendStore";

/** An order in these states has its lockup funded: the invoice is being paid or is paid. */
const FUNDED = new Set(["IN_FLIGHT", "SETTLING", "COMPLETED"]);
/** Ended without paying the invoice: a record funded for such an order does not block it. */
const UNPAID_ENDED = new Set(["FAILED", "REFUNDED", "EXPIRED", "CANCELLED"]);

/**
 * Whether this wallet ever started a Lightning send for a payment hash: one on
 * record (in flight, funded, or abandoned at the passkey prompt) or one that
 * settled and was deleted. Fails closed: no wallet identity or an unreadable
 * store counts as started.
 *
 * `exceptDeclinedOrderId`: that order's record does not count while it is
 * provably never-sent, i.e. the user cancelled its passkey prompt and no
 * funding txid exists for it (#1780). The caller still checks that order's
 * action journal.
 */
export async function lightningSendStartedFor(
  paymentHash: string,
  options: { exceptDeclinedOrderId?: string } = {},
): Promise<boolean> {
  try {
    const owner = await getArkadeLightningSendOwnerKey();
    if (!owner) return true;
    return await hasArkadeLightningSendFor(owner, paymentHash, options);
  } catch {
    return true;
  }
}

/**
 * The send this wallet already funded for a payment hash, from its own
 * records: an order of this invoice in a funded state (COMPLETED first), or a
 * send record with a funding txid. Null when there is none. Read before the
 * balance check, which the first payment's own debit makes fail, so a paid
 * invoice says "already paid" instead of "insufficient funds" (#2008). Fails
 * open: the corridor's own one-order-per-invoice guard still runs after it.
 */
export async function fundedLightningSendFor(
  paymentHash: string,
): Promise<{ orderId: string; status: string } | null> {
  const hash = String(paymentHash || "").toLowerCase();
  if (!hash) return null;
  // Orders of this invoice that ended without paying it (refunded, failed):
  // their funded record must not block paying the invoice again.
  const unpaid = new Set<string>();
  try {
    await SwapKitV2OrderStore.hydrate();
    const mine = SwapKitV2OrderStore.list().filter(
      (order) =>
        order.flow === "arkade_lightning" &&
        order.idempotencyKey.toLowerCase().includes(`:${hash}`),
    );
    const orders = mine.filter((order) => FUNDED.has(String(order.status || "").toUpperCase()));
    for (const order of mine) {
      if (UNPAID_ENDED.has(String(order.status || "").toUpperCase())) unpaid.add(order.orderId);
    }
    const order =
      orders.find((row) => row.status.toUpperCase() === "COMPLETED") ?? orders[0] ?? null;
    if (order) return { orderId: order.orderId, status: order.status.toUpperCase() };
  } catch {}
  try {
    const owner = await getArkadeLightningSendOwnerKey();
    if (!owner) return null;
    const record = (await listArkadeLightningSends(owner)).find(
      (row) =>
        String(row.paymentHash || "").toLowerCase() === hash &&
        !!row.fundingTxid &&
        !unpaid.has(row.txId),
    );
    if (record) return { orderId: record.txId, status: "IN_FLIGHT" };
  } catch {}
  return null;
}
