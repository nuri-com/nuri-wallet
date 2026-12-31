import { describe, expect, it } from "vitest";
import {
  type LnurlPayParams,
  assertLnurlInvoiceMatchesMetadata,
  isAllowedLnurlUrl,
  lnurlOffersArkadeRail,
  lnurlPayBoundsSats,
} from "../../services/bitcoin/LnurlService";
import { ArkAddress } from "@arkade-os/sdk";
import { haveSameArkServer } from "./address";
import { parseBitcoinUri } from "./uri";

const baseParams = (over: Partial<LnurlPayParams> = {}): LnurlPayParams => ({
  callback: "https://pay.example/callback",
  minSendableMsats: 1000,
  maxSendableMsats: 10_000_000,
  metadata: "[]",
  description: null,
  domain: "pay.example",
  commentAllowed: 0,
  paymentOptions: [],
  transferAmounts: [],
  payRequestUrl: "https://pay.example/.well-known/lnurlp/alice",
  ...over,
});

describe("haveSameArkServer", () => {
  it("matches Ark addresses that share an operator signer", () => {
    const server = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const other = Uint8Array.from({ length: 32 }, (_, i) => i + 2);
    const vtxo = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    const left = new ArkAddress(server, vtxo, "ark").encode();
    const same = new ArkAddress(server, vtxo, "ark").encode();
    const foreign = new ArkAddress(other, vtxo, "ark").encode();
    expect(haveSameArkServer(left, same)).toBe(true);
    expect(haveSameArkServer(left, foreign)).toBe(false);
  });
});

describe("parseBitcoinUri", () => {
  it("reads BIP21 query keys in any case", () => {
    const parsed = parseBitcoinUri(
      "BITCOIN:BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4?AMOUNT=0.00001000&LIGHTNING=LNBC1TEST&ARK=ARK1QQEXAMPLE",
    );
    expect(parsed?.amountSats).toBe(1000);
    expect(parsed?.lightning).toBe("LNBC1TEST");
    expect(parsed?.ark).toBe("ark1qqexample");
  });
});

describe("LNURL pay helpers", () => {
  it("allows HTTPS and local HTTP LNURL hosts", () => {
    expect(isAllowedLnurlUrl("https://pay.example/callback")).toBe(true);
    expect(isAllowedLnurlUrl("http://localhost:8080/lnurl")).toBe(true);
    expect(isAllowedLnurlUrl("http://pay.example/callback")).toBe(false);
  });

  it("prefers an available Arkade payment option", () => {
    const params = baseParams({
      paymentOptions: [
        {
          id: "lightning",
          type: "lightning",
          available: true,
          minSendableMsats: 1000,
          maxSendableMsats: 1_000_000,
        },
        {
          id: "arkade",
          type: "arkade",
          available: true,
          minSendableMsats: 330_000,
          maxSendableMsats: 5_000_000,
        },
      ],
    });
    expect(lnurlOffersArkadeRail(params)).toBe(true);
    expect(lnurlPayBoundsSats(params)).toEqual({ minSats: 330, maxSats: 5000 });
  });

  it("accepts the legacy Ark transferAmounts flag", () => {
    expect(
      lnurlOffersArkadeRail(baseParams({ transferAmounts: [{ method: "Ark", available: true }] })),
    ).toBe(true);
  });

  it("allows an invoice that carries a plain description", () => {
    const invoice =
      "lnbc10u1p4ndwc7pp5u9hr5ejtlctmemd2uft7r3etf8v659ls9w8mgtk7hznw5kdtglsqdqz9ccqzdyxqrpwusp57ck0vnruj6sxs8z2c3sthhjmk9ls4usrrgrf424rsdd2rc9tqkcs9qxpqysgq3jxd64jel54htkqzngrs7ce9yj298cc9qy3mfdfenhkxqd5pmqez468lz5kk2c3pdl77mygqw9heg0zwurx7yc66s5fgc2cnv33ly5cqt93gss";
    expect(() =>
      assertLnurlInvoiceMatchesMetadata(invoice, '[["text/plain","Pay"]]'),
    ).not.toThrow();
  });
});
