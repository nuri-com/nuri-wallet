import { maxFundAmountSats } from "../../services/swapkit/SwapKitArkadeIntentsCreate";

/** A balance that can move sats to Bitcoin Lightning, and the most it can move. */
export type LightningTopUpSource = {
  key: "onchain" | "wallet" | "dollar";
  /** Its own fee-adjusted maximum in sats, or null while unknown. */
  maxSats: number | null;
};

export type LightningTopUp = {
  from: LightningTopUpSource["key"];
  /** How far the invoice is over the stated Lightning maximum. */
  shortfallSats: number;
  /** What to move to Bitcoin Lightning so the invoice fits afterwards. */
  moveSats: number;
};

/**
 * A fixed Lightning invoice larger than what Bitcoin Lightning can pay: the
 * balance that can cover the difference, and how much to move (#1709).
 *
 * The invoice is never changed. What has to arrive is what the invoice's
 * lockup needs (its amount plus the Lightning spread, `maxFundAmountSats`)
 * and the node's change floor, less what Lightning already holds: with that
 * much more the invoice fits under the balance less the floor, the plain case
 * the send accepts. Sources are tried in the order given; one whose maximum is
 * unknown or too small is skipped. Null when nothing is short or nothing can
 * cover it.
 */
export function lightningTopUpFor(input: {
  invoiceSats: number;
  /** The Lightning maximum the screen states (what it accepts). */
  lightningMaxSats: number | null;
  /** What Bitcoin Lightning holds for this send. */
  lightningBalanceSats: number | null;
  /** The node's VTXO floor, 0 when unknown. */
  reserveSats: number;
  sources: readonly LightningTopUpSource[];
}): LightningTopUp | null {
  const invoice = Math.trunc(Number(input.invoiceSats) || 0);
  const { lightningMaxSats, lightningBalanceSats } = input;
  if (!(invoice > 0) || lightningMaxSats === null || lightningBalanceSats === null) return null;
  if (invoice <= lightningMaxSats) return null;
  const reserve = Math.max(0, Math.trunc(Number(input.reserveSats) || 0));
  const balance = Math.max(0, Math.trunc(lightningBalanceSats));
  const shortfallSats = invoice - Math.max(0, Math.trunc(lightningMaxSats));
  const moveSats = Math.max(shortfallSats, maxFundAmountSats(invoice) + reserve - balance);
  const source = input.sources.find(
    (candidate) => candidate.maxSats !== null && candidate.maxSats >= moveSats,
  );
  return source ? { from: source.key, shortfallSats, moveSats } : null;
}
