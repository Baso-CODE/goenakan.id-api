/** Currency catalog and Auto selection are separate: Auto never selects an unused
 * currency merely because it exists in the catalog. No FX conversion.
 */
export const SALES_CURRENCY_SCOPE = "master-native-currency-v1" as const;
export type SalesCurrencyMode = "auto" | "manual";

// Currency master DTO accepts 3–5 characters. Use canonical uppercase alphanumeric
// codes (including standard three-letter codes), not arbitrary user-provided labels.
export function isSalesCurrencyCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z0-9]{3,5}$/.test(value);
}
export function salesCurrencyCodes(records: { code: string }[]): string[] {
  return [...new Set(records.map(row => row.code).filter(isSalesCurrencyCode))].sort();
}

/** Preserve existing per-period preference: observed IDR, otherwise the
 * alphabetically first observed code. For an empty period prefer configured IDR
 * or the first configured currency; a missing catalog is an error.
 */
export function resolveSalesCurrency(
  currencies: string[],
  observed: string[],
  requested?: string,
) {
  if (!currencies.length) throw new RangeError("Currency master is empty");
  if (requested !== undefined && !currencies.includes(requested)) {
    throw new RangeError("Currency not found");
  }
  const observedCurrencies = [...new Set(observed)].sort();
  if (observedCurrencies.some(code => !currencies.includes(code))) {
    throw new RangeError("Transaction currency is not available in the currency master");
  }
  const currency = requested ??
    (observedCurrencies.includes("IDR")
      ? "IDR"
      : observedCurrencies[0] ?? (currencies.includes("IDR") ? "IDR" : currencies[0]));
  const currencyMode: SalesCurrencyMode = requested === undefined ? "auto" : "manual";
  return { currency, currencyMode, currencies, observedCurrencies, currencyScope: SALES_CURRENCY_SCOPE };
}
