// The rows of a send's review sheet (operation.html boards 2, 5, 7, 9), from
// the design's four rules: who it goes to; what leaves, in its own currency
// (the fiat value after every bitcoin amount); what arrives only when it
// differs from what leaves, else "No fee"; an invoice's expiry on its row.
// A fee this screen cannot know yet gets no row at all, never "No fee".

import { groupCount } from "../formatting";

export type ReviewRow = {
  key: "to" | "invoice" | "send" | "receive" | "fee";
  label: string;
  text: string;
  suffix?: string;
  /** The whole address paid, written out in full under the value. */
  address?: string;
};

export type ReviewFigure = { text: string; suffix?: string };

export type ReviewInput = {
  to:
    | {
        kind: "person";
        name: string | null;
        detail: string | null;
        /** The address paid, when no handle names it: shown whole (Emin, 24 Nov 2026). */
        address?: string | null;
      }
    | { kind: "invoice"; invoice: string; expires?: string };
  send: ReviewFigure;
  /**
   * What the recipient gets: `"same"` when nothing comes off on the way,
   * a figure when it differs, `null` when the fee is not known yet.
   */
  receive: ReviewFigure | "same" | null;
};

export type ReviewLabels = {
  to: string;
  invoice: string;
  youSend: string;
  youPay: string;
  theyGet: string;
  fee: string;
  noFee: string;
};

export function reviewRows(input: ReviewInput, labels: ReviewLabels): ReviewRow[] {
  const rows: ReviewRow[] = [];
  const { to } = input;
  if (to.kind === "invoice") {
    rows.push({
      key: "invoice",
      label: labels.invoice,
      text: to.invoice,
      ...(to.expires ? { suffix: to.expires } : {}),
    });
  } else {
    // The review is where an address is checked before it is paid, so it is
    // written out whole, not shortened as in the top bar (Emin, 24 Nov 2026).
    const address = to.address?.trim() || null;
    if (address && !to.name) {
      rows.push({ key: "to", label: labels.to, text: address, address });
    } else if (address && to.name) {
      rows.push({ key: "to", label: labels.to, text: to.name, address });
    } else {
      const text = to.name ?? to.detail;
      if (text) {
        rows.push({
          key: "to",
          label: labels.to,
          text,
          ...(to.name && to.detail ? { suffix: to.detail } : {}),
        });
      }
    }
  }
  rows.push({
    key: "send",
    // An invoice is paid; everything else is sent.
    label: to.kind === "invoice" ? labels.youPay : labels.youSend,
    text: input.send.text,
    ...(input.send.suffix ? { suffix: input.send.suffix } : {}),
  });
  if (input.receive === "same") {
    rows.push({ key: "fee", label: labels.fee, text: labels.noFee });
  } else if (input.receive) {
    rows.push({
      key: "receive",
      label: labels.theyGet,
      text: input.receive.text,
      ...(input.receive.suffix ? { suffix: input.receive.suffix } : {}),
    });
  }
  return rows;
}

/** "₿ 21 210": a sats figure with the app's grouping. */
export function satsFigure(sats: number): string {
  return `\u20bf ${groupCount(Math.max(0, Math.round(sats)))}`;
}
