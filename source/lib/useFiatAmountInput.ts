import { useCallback, useMemo, useState } from "react";
import { truncateDecimalString } from "./amounts";

/**
 * A typed amount as the field holds it: a comma read as the decimal point,
 * leading zeros dropped, a trailing point kept while typing. `null` when it has
 * more than `decimals` decimals: the field keeps its previous amount and says
 * why, it is never cut to fit.
 */
export function normalizeAmountText(text: string, decimals: number): string | null {
  const cleaned = text.replace(/,/g, ".");
  if (!cleaned) return "";
  // Integer part may be empty so a leading "." is accepted (".5" => "0.5").
  const match = cleaned.match(/^(\d*)(?:\.(\d*))?/);
  if (!match || (!match[1] && match[2] == null)) return "";
  // Strip leading zeros but keep a single "0" ("002" => "2", "0" => "0").
  const intPart = (match[1] || "0").replace(/^0+(?=\d)/, "");
  const decPart = (match[2] || "").replace(/[^0-9]/g, "");
  if (decPart.length > decimals) return null;
  const trailingDot = cleaned.endsWith(".") && !cleaned.includes("..") && decPart.length === 0;
  const normalized =
    decPart.length > 0 ? `${intPart}.${decPart}` : trailingDot ? `${intPart}.` : intPart;
  const numeric = Number(normalized.endsWith(".") ? normalized.slice(0, -1) : normalized);
  return Number.isFinite(numeric) ? normalized : "";
}

/**
 * Shared hook for fiat amount text input handling. Normalizes comma→dot, holds
 * at most `decimals` decimals (2 unless the screen moves a token with more).
 * Reports exceedsBalance — the consumer must disable the CTA + show inline error when true.
 * Reports tooPrecise when the last input had more decimals than that, and was refused.
 */
export function useFiatAmountInput(opts?: {
  maxAmount?: number | null;
  minAmount?: number;
  decimals?: number;
}) {
  const decimals = opts?.decimals ?? 2;
  const [amount, setAmountText] = useState<string>("");
  const [tooPrecise, setTooPrecise] = useState(false);

  const setAmount = useCallback((value: string) => {
    setTooPrecise(false);
    setAmountText(value);
  }, []);

  const availableDisplay = useMemo(() => {
    if (opts?.maxAmount == null || !Number.isFinite(opts.maxAmount)) return null;
    const truncated = truncateDecimalString(String(opts.maxAmount), decimals);
    return Math.max(0, Number(truncated));
  }, [opts?.maxAmount, decimals]);

  const parsedAmount = useMemo(() => {
    const n = Number(amount || "0");
    return Number.isFinite(n) ? n : 0;
  }, [amount]);

  const exceedsBalance = useMemo(() => {
    if (availableDisplay == null) return false;
    return parsedAmount > (availableDisplay || 0);
  }, [parsedAmount, availableDisplay]);

  const minEurAmount = opts?.minAmount ?? 0.01;
  const isBelowMinimum = parsedAmount < minEurAmount;

  const handleChangeText = (text: string) => {
    const next = normalizeAmountText(text, decimals);
    setTooPrecise(next === null);
    if (next !== null) setAmountText(next);
  };

  return {
    amount,
    setAmount,
    handleChangeText,
    parsedAmount,
    exceedsBalance,
    isBelowMinimum,
    availableDisplay,
    tooPrecise,
  };
}
