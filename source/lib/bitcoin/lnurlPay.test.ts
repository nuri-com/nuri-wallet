import { describe, expect, it } from "vitest";
import { ArkAddress } from "@arkade-os/sdk";
import {
  type LnurlPayParams,
  assertLnurlInvoiceMatchesMetadata,
  isAllowedLnurlUrl,
  lnurlDirectPayOption,
} from "../../services/bitcoin/LnurlService";
import { haveSameOperatorKey } from "./address";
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
  ...over,
});

const operatorAddress = (seed: number): string => {
  const operator = Uint8Array.from({ length: 32 }, (_, i) => i + seed);
  const outputKey = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
  return new ArkAddress(operator, outputKey, "ark").encode();
};

describe("haveSameOperatorKey", () => {
  it("matches addresses that share an operator key", () => {
    const left = operatorAddress(1);
    const same = operatorAddress(1);
    const foreign = operatorAddress(2);
    expect(haveSameOperatorKey(left, same)).toBe(true);
    expect(haveSameOperatorKey(left, foreign)).toBe(false);
  });
});

describe("parseBitcoinUri", () => {
  it("reads BIP21 query keys in any case", () => {
    const address = operatorAddress(1);
    const parsed = parseBitcoinUri(
      `BITCOIN:BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4?AMOUNT=0.00001000&LIGHTNING=LNBC1TEST&ARK=${address.toUpperCase()}`,
    );
    expect(parsed?.amountSats).toBe(1000);
    expect(parsed?.lightning).toBe("LNBC1TEST");
    expect(parsed?.ark).toBe(address);
  });
});

describe("LNURL pay helpers", () => {
  it("allows HTTPS and local HTTP LNURL hosts", () => {
    expect(isAllowedLnurlUrl("https://pay.example/callback")).toBe(true);
    expect(isAllowedLnurlUrl("http://localhost:8080/lnurl")).toBe(true);
    expect(isAllowedLnurlUrl("http://pay.example/callback")).toBe(false);
  });

  it("selects an available direct-pay option", () => {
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
    expect(lnurlDirectPayOption(params)?.id).toBe("arkade");
  });

  it("allows an invoice that carries a plain description", () => {
    const invoice =
      "lnbc10u1p4ndwc7pp5u9hr5ejtlctmemd2uft7r3etf8v659ls9w8mgtk7hznw5kdtglsqdqz9ccqzdyxqrpwusp57ck0vnruj6sxs8z2c3sthhjmk9ls4usrrgrf424rsdd2rc9tqkcs9qxpqysgq3jxd64jel54htkqzngrs7ce9yj298cc9qy3mfdfenhkxqd5pmqez468lz5kk2c3pdl77mygqw9heg0zwurx7yc66s5fgc2cnv33ly5cqt93gss";
    expect(() =>
      assertLnurlInvoiceMatchesMetadata(invoice, '[["text/plain","Pay"]]'),
    ).not.toThrow();
  });

  it("rejects a description hash that does not match the pay-request metadata", () => {
    const invoice =
      "lnbc20m1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqhp58yjmdan79s6qqdhdzgynm4zwqd5d7xmw5fk98klysy043l2ahrqs9qrsgq7ea976txfraylvgzuxs8kgcw23ezlrszfnh8r6qtfpr6cxga50aj6txm9rxrydzd06dfeawfk6swupvz4erwnyutnjq7x39ymw6j38gp7ynn44";
    const metadata =
      "One piece of chocolate cake, one icecream cone, one pickle, one slice of swiss cheese, one slice of salami, one lollypop, one piece of cherry pie, one sausage, one cupcake, and one slice of watermelon";
    expect(() => assertLnurlInvoiceMatchesMetadata(invoice, metadata)).not.toThrow();
    expect(() => assertLnurlInvoiceMatchesMetadata(invoice, "other metadata")).toThrow(
      /does not match/,
    );
  });
});
