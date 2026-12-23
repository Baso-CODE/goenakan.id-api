/**
 * Website MOQ follows the lowest quantity of the existing effective price tiers.
 * No tier = regular unit sale (MOQ 1). Never trust a client-supplied minimum.
 */
type QuantityTier = { minQuantity: number; freightMode?: string | null };

export function minimumFromTiers(tiers: readonly QuantityTier[]): number {
  const quantities = tiers
    .map((tier) => tier.minQuantity)
    .filter((quantity) => Number.isSafeInteger(quantity) && quantity > 0);
  return quantities.length ? Math.min(...quantities) : 1;
}

function tiersForFreight(tiers: readonly QuantityTier[], isAir: boolean) {
  const matching = tiers.filter((tier) =>
    isAir ? tier.freightMode === "AIR" : !tier.freightMode || tier.freightMode === "SEA",
  );
  return matching.length ? matching : tiers;
}

export function resolveMinimumOrderQuantity(
  productTiers: readonly QuantityTier[],
  variantTiers: readonly QuantityTier[] = [],
  isAir = false,
): number {
  // Preserve existing cart/checkout pricing precedence, including mode fallback.
  const effective = variantTiers.length
    ? tiersForFreight(variantTiers, isAir)
    : tiersForFreight(productTiers, isAir);
  return minimumFromTiers(effective);
}

export function isAirFreight(customization: unknown): boolean {
  try {
    const data = typeof customization === "string"
      ? JSON.parse(customization)
      : customization;
    return data?.freightMode === "AIR";
  } catch {
    return false;
  }
}

export function isPositiveIntegerQuantity(quantity: unknown): quantity is number {
  return typeof quantity === "number" && Number.isSafeInteger(quantity) && quantity > 0;
}

export function minimumOrderQuantityError(
  quantity: unknown,
  minimum: number,
  productName: string,
): string | null {
  if (!isPositiveIntegerQuantity(quantity)) return "Jumlah produk harus berupa bilangan bulat positif.";
  if (quantity < minimum) return `Minimum pembelian ${productName} adalah ${minimum} pcs.`;
  return null;
}
