// What the confirm sheet shows for a WalletConnect request: label keys under
// screen.WalletConnect plus plain values, so the sheet only renders.
import { formatUnits } from "viem";
import { WC_CHAIN_NAMES, type WcRequest } from "./wcPolicy";

export type WcRow = {
  label:
    | "site"
    | "network"
    | "amount"
    | "to"
    | "spender"
    | "contract"
    | "type"
    | "message"
    | "value";
  value: string;
};

export type WcWarning = "unverified" | "invalid" | "approval" | "contract";

export type WcDescription = {
  title: "payTitle" | "signTitle" | "messageTitle";
  rows: WcRow[];
  warnings: WcWarning[];
  /**
   * Everything that will be signed, unclipped: the complete typed data (every
   * nested entry), the whole message, or the whole calldata. The compact rows
   * above are a summary; this is what the user can read to see all of it.
   */
  details: string | null;
};

/**
 * The site as the user should judge it: its name AND its web address. The name is
 * whatever the site calls itself, so the address (host) is what identifies it.
 */
export function siteLabel(site: { name: string; url: string }): string {
  let host = "";
  try {
    host = new URL(site.url).host;
  } catch {}
  return host && host !== site.name ? `${site.name} (${host})` : site.name;
}

const nativeSymbol = (chainId: number) => (chainId === 137 ? "POL" : "ETH");

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

export function describeRequest(input: {
  request: Exclude<WcRequest, { method: "wallet_switchEthereumChain" }>;
  siteName: string;
  trust: "valid" | "unknown" | "invalid";
  token: { symbol: string; decimals: number } | null;
}): WcDescription {
  const { request, siteName, trust, token } = input;
  const rows: WcRow[] = [
    { label: "site", value: siteName },
    { label: "network", value: WC_CHAIN_NAMES[request.chainId] ?? `Chain ${request.chainId}` },
  ];
  const warnings: WcWarning[] = [];
  if (trust === "invalid") warnings.push("invalid");
  else if (trust === "unknown") warnings.push("unverified");

  const tokenAmount = (amount: bigint) =>
    token ? `${formatUnits(amount, token.decimals)} ${token.symbol}` : amount.toString();

  switch (request.method) {
    case "eth_sendTransaction": {
      const s = request.summary;
      if (s.kind === "token-transfer") {
        rows.push({ label: "amount", value: tokenAmount(s.amount) });
        rows.push({ label: "to", value: s.to });
        if (!token) rows.push({ label: "contract", value: s.token });
      } else if (s.kind === "token-approval") {
        warnings.push("approval");
        rows.push({ label: "amount", value: tokenAmount(s.amount) });
        rows.push({ label: "spender", value: s.spender });
        if (!token) rows.push({ label: "contract", value: s.token });
      } else if (s.kind === "native-transfer") {
        rows.push({
          label: "amount",
          value: `${formatUnits(s.value, 18)} ${nativeSymbol(request.chainId)}`,
        });
        rows.push({ label: "to", value: s.to });
      } else {
        warnings.push("contract");
        rows.push({ label: "contract", value: s.to });
        if (s.value > 0n) {
          rows.push({
            label: "value",
            value: `${formatUnits(s.value, 18)} ${nativeSymbol(request.chainId)}`,
          });
        }
      }
      return {
        title: "payTitle",
        rows,
        warnings,
        details: request.tx.data && request.tx.data !== "0x" ? request.tx.data : null,
      };
    }
    case "eth_signTypedData_v4": {
      const s = request.summary;
      rows.push({ label: "type", value: s.primaryType });
      if (s.verifyingContract) rows.push({ label: "contract", value: s.verifyingContract });
      const preferred = ["to", "spender", "recipient", "value", "amount"];
      const ordered = [
        ...preferred.flatMap((key) => s.fields.filter((f) => f.key === key)),
        ...s.fields.filter((f) => !preferred.includes(f.key)),
      ].slice(0, 4);
      for (const field of ordered)
        rows.push({ label: "value", value: `${field.key}: ${field.value}` });
      return {
        title: "signTitle",
        rows,
        warnings,
        details: JSON.stringify(request.typedData, null, 2),
      };
    }
    case "personal_sign": {
      rows.push({
        label: "message",
        value: request.text !== null ? clip(request.text, 240) : clip(request.message, 120),
      });
      return {
        title: "messageTitle",
        rows,
        warnings,
        details: request.text !== null ? request.text : request.message,
      };
    }
  }
}
