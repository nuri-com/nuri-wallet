// lib/receive/receiveTarget.ts
// What the "From a bitcoin wallet" screen shows and its QR carries
// (home-receive-add.html): Lightning without an amount = the Lightning
// address; Lightning with an amount = the invoice made for it; Onchain = the
// address of the balance it lands in, with the amount written into the QR when
// there is one (a BIP 21 link every bitcoin wallet reads).

export type ReceiveTab = "lightning" | "onchain";
/** Where an onchain payment lands: the Lightning balance (today's "Instant"
 * address, joined after the unlock) or the onchain balance. */
export type ReceiveLanding = "lightning" | "onchain";

export type ReceiveTarget = {
  kind: "lightning-address" | "invoice" | "address";
  /** What the row shows and Copy copies. */
  value: string;
  /** What the QR encodes. */
  qr: string;
};

/** Sats as decimal bitcoin with no trailing zeros ("0.00021"). */
export function satsToBtcString(sats: number): string {
  const whole = Math.max(0, Math.trunc(sats));
  const btc = Math.floor(whole / 1e8);
  const rest = String(whole % 1e8)
    .padStart(8, "0")
    .replace(/0+$/, "");
  return rest ? `${btc}.${rest}` : String(btc);
}

export function receiveTarget(params: {
  tab: ReceiveTab;
  landing: ReceiveLanding;
  amountSats: number | null;
  lightningAddress: string | null;
  invoice: string | null;
  instantAddress: string | null;
  onchainAddress: string | null;
}): ReceiveTarget | null {
  const { tab, landing, amountSats, lightningAddress, invoice, instantAddress, onchainAddress } =
    params;
  if (tab === "lightning") {
    if (amountSats && amountSats > 0) {
      return invoice ? { kind: "invoice", value: invoice, qr: invoice } : null;
    }
    return lightningAddress
      ? { kind: "lightning-address", value: lightningAddress, qr: lightningAddress }
      : null;
  }
  const address = landing === "onchain" ? onchainAddress : instantAddress;
  if (!address) return null;
  const qr =
    amountSats && amountSats > 0
      ? `bitcoin:${address}?amount=${satsToBtcString(amountSats)}`
      : address;
  return { kind: "address", value: address, qr };
}
