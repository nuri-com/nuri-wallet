// lib/wirex/cardDetailsFailure.ts
// Tells a dropped connection from an answer. Card details themselves are shown
// by Wirex's PCI SDK (#2070); the old reveal's failure codes went with it.

/** No answer reached us: offline, DNS, TLS, aborted or timed out. */
export function isCardDetailsTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;
  const msg = error.message.toLowerCase();
  return (
    msg.includes("network request failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("network error") ||
    // Firefox: "NetworkError when attempting to fetch resource."
    msg.includes("networkerror") ||
    msg.includes("fetch failed") ||
    msg.includes("load failed") ||
    msg.includes("timed out") ||
    msg.includes("timeout")
  );
}
