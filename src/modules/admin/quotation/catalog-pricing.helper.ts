interface PricingTier {
  minQuantity: number;
  maxQuantity?: number | null;
  price: number;
  freightMode?: string | null;
}

interface PricingVariant {
  id: string;
  price: number | null;
  combinationIds: string[];
  priceTiers?: PricingTier[];
}

interface PricingProduct {
  basePrice: number;
  priceTiers?: PricingTier[];
  availableAttributes?: {
    attributeId: string;
    values: {
      valueId: string;
      priceModifier: number;
    }[];
  }[];
}

type PricingSelections = Record<string, string | string[]>;

export function calculateCatalogPrice(
  product: PricingProduct,
  variant: PricingVariant | null | undefined,
  selections: PricingSelections,
  quantity: number,
) {
  const productBasePrice = Number(product.basePrice || 0);

  const selectedValueIds = new Set(
    Object.values(selections || {})
      .flat()
      .filter(Boolean),
  );

  const variantValueIds = new Set(variant?.combinationIds || []);

  let totalSelectedModifiers = 0;
  let additionalModifiers = 0;

  // ==========================================
  // 1. ATTRIBUTE MODIFIERS
  // ==========================================
  for (const attribute of product.availableAttributes || []) {
    for (const option of attribute.values || []) {
      if (!selectedValueIds.has(option.valueId)) {
        continue;
      }

      const modifier = Number(option.priceModifier || 0);

      totalSelectedModifiers += modifier;

      // Modifier pembentuk varian sudah termasuk
      // dalam harga varian.
      if (!variantValueIds.has(option.valueId)) {
        additionalModifiers += modifier;
      }
    }
  }

  // ==========================================
  // 2. BASE PRICE
  // ==========================================
  const variantPrice = Number(variant?.price ?? 0);

  const hasVariantPrice =
    !!variant && Number.isFinite(variantPrice) && variantPrice > 0;

  const basePrice = hasVariantPrice ? variantPrice : productBasePrice;

  const extraModifiers = hasVariantPrice
    ? additionalModifiers
    : totalSelectedModifiers;

  // ==========================================
  // 3. ACTIVE PRICE TIERS
  // ==========================================
  const seaTiers = (tiers: PricingTier[] = []) =>
    tiers.filter((tier) => !tier.freightMode || tier.freightMode === "SEA");

  const variantTiers = seaTiers(variant?.priceTiers);

  const productTiers = seaTiers(product.priceTiers);

  const variantPriceDifference = hasVariantPrice
    ? variantPrice - productBasePrice
    : 0;

  // Prioritas tier varian.
  // Jika tidak tersedia, gunakan tier produk
  // ditambah selisih harga varian.
  const activeTiers =
    variantTiers.length > 0
      ? variantTiers
      : productTiers.map((tier) => ({
          ...tier,
          price: Math.max(0, Number(tier.price) + variantPriceDifference),
        }));

  // ==========================================
  // 4. MATCH TIER BY QUANTITY
  // ==========================================
  const applicableTier = [...activeTiers]
    .sort((a, b) => b.minQuantity - a.minQuantity)
    .find(
      (tier) =>
        quantity >= tier.minQuantity &&
        (tier.maxQuantity == null || quantity <= tier.maxQuantity),
    );

  const tierBasePrice = applicableTier
    ? Number(applicableTier.price)
    : basePrice;

  // ==========================================
  // 5. FINAL PRICE
  // ==========================================
  const modifierForTier = extraModifiers;

  const unitPrice = Math.max(
    0,
    tierBasePrice + (applicableTier ? modifierForTier : extraModifiers),
  );

  return {
    productBasePrice,
    variantBasePrice: basePrice,
    totalSelectedModifiers,
    additionalModifiers: extraModifiers,

    baseUnitPrice: Math.max(0, basePrice + extraModifiers),

    unitPrice,
    subtotal: unitPrice * quantity,

    applicableTier: applicableTier || null,

    activeTiers: activeTiers.map((tier) => ({
      ...tier,
      price: Math.max(0, Number(tier.price) + modifierForTier),
    })),
  };
}
