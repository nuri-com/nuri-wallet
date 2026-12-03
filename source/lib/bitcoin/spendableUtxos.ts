// Which of an address's coins are its balance and which are still on their way
// in (#2124). A confirmed coin is balance. An unconfirmed coin is balance only
// when it is the wallet's own change: its transaction spends nothing but this
// address's coins, so no one else can take it back. Anything else unconfirmed
// (an exit landing, someone paying the wallet) is pending until it confirms:
// it is neither shown as balance nor offered to send or exchange.

import type { AddressTx } from "../../types/bitcoin";

export type CoinLike = { txid: string; value: number; status?: { confirmed?: boolean } | null };

export type SpendableSplit<C extends CoinLike> = {
  /** Confirmed coins and the wallet's own unconfirmed change. */
  spendable: C[];
  /** Unconfirmed coins paid in from elsewhere. */
  pendingIncoming: C[];
};

/** Whether a transaction spends only `address`'s own coins. */
export function spendsOnlyFrom(tx: AddressTx | null | undefined, address: string): boolean {
  const own = address.trim().toLowerCase();
  const inputs = tx?.vin ?? [];
  if (!own || inputs.length === 0) return false;
  return inputs.every(
    (input) =>
      String(input?.prevout?.scriptpubkey_address ?? "")
        .trim()
        .toLowerCase() === own,
  );
}

/**
 * `fundingTxs` holds the transaction of every unconfirmed coin that could be
 * read; a coin whose transaction is missing counts as pending (never as
 * balance on a guess).
 */
export function splitSpendable<C extends CoinLike>(
  coins: readonly C[],
  fundingTxs: ReadonlyMap<string, AddressTx | null>,
  address: string,
): SpendableSplit<C> {
  const spendable: C[] = [];
  const pendingIncoming: C[] = [];
  for (const coin of coins) {
    if (coin.status?.confirmed === true) {
      spendable.push(coin);
      continue;
    }
    const tx = fundingTxs.get(coin.txid.toLowerCase()) ?? null;
    if (spendsOnlyFrom(tx, address)) spendable.push(coin);
    else pendingIncoming.push(coin);
  }
  return { spendable, pendingIncoming };
}

export const sumCoins = (coins: readonly CoinLike[]): number =>
  coins.reduce((sum, coin) => sum + (Number(coin.value) || 0), 0);
