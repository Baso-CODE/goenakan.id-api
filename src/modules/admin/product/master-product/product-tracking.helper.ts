interface TrackingPriceTier {
  id?: string;
  minQuantity: number;
  price: unknown;
  freightMode?: string | null;
}

interface TrackingVariant {
  id: string;
  sku?: string | null;
  price?: unknown;
  priceTiers?: TrackingPriceTier[];
}

interface TrackingProduct {
  sku?: string | null;
  basePrice: unknown;

  category?: {
    name_en?: string | null;
  } | null;

  itemCategory?: {
    name?: string | null;
  } | null;

  priceTiers?: TrackingPriceTier[];
  productVariants?: TrackingVariant[];
}

// Urutan konsisten untuk list dan detail.
// ID menjadi tie-breaker apabila createdAt sama.
export const trackingVariantOrderBy = [
  { createdAt: "asc" as const },
  { id: "asc" as const },
];

// List hanya membutuhkan varian pertama.
// Tidak mengambil seluruh kombinasi varian.
export const firstTrackingVariantQuery = {
  take: 1,
  orderBy: trackingVariantOrderBy,
  select: {
    id: true,
    sku: true,
    price: true,

    priceTiers: {
      select: {
        id: true,
        minQuantity: true,
        price: true,
        freightMode: true,
      },
    },
  },
};

function normalizePrice(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const price = Number(value);

  return Number.isFinite(price) && price >= 0 ? price : null;
}

function findFirstSeaTier(tiers: TrackingPriceTier[] = []) {
  return tiers
    .filter((tier) => !tier.freightMode || tier.freightMode === "SEA")
    .sort(
      (a, b) =>
        a.minQuantity - b.minQuantity || (a.id || "").localeCompare(b.id || ""),
    )[0];
}

// ==========================================
// TRACKING PRICE IDR
// ==========================================
export function resolveProductTrackingPriceIdr(
  product: TrackingProduct,
  variant?: TrackingVariant | null,
): number | null {
  const productTier = findFirstSeaTier(product.priceTiers);

  const productBasePrice = normalizePrice(product.basePrice);

  if (!variant) {
    return productTier ? normalizePrice(productTier.price) : productBasePrice;
  }

  const variantTier = findFirstSeaTier(variant.priceTiers);

  if (variantTier) {
    return normalizePrice(variantTier.price);
  }

  const variantBasePrice = normalizePrice(variant.price ?? product.basePrice);

  if (variantBasePrice === null) {
    return null;
  }

  if (productTier) {
    const tierPrice = normalizePrice(productTier.price);

    if (tierPrice === null || productBasePrice === null) {
      return null;
    }

    return Math.max(0, tierPrice + (variantBasePrice - productBasePrice));
  }

  return variantBasePrice;
}

// ==========================================
// TRACKING METADATA FOR PRODUCT CARDS
// ==========================================
export function buildProductTrackingFields(product: TrackingProduct) {
  const variant = product.productVariants?.[0];

  return {
    sku: product.sku?.trim() || null,

    trackingVariantId: variant?.id || null,

    trackingVariantSku: variant?.sku?.trim() || null,

    itemCategoryEn: product.category?.name_en?.trim() || null,

    itemCategoryName: product.itemCategory?.name?.trim() || null,

    trackingPriceIdr: resolveProductTrackingPriceIdr(product, variant),
  };
}
