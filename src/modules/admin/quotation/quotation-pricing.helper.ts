import { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";
import { calculateCatalogPrice } from "./catalog-pricing.helper";

export const quotationProductSelect = {
  name: true,
  basePrice: true,

  priceTiers: {
    select: {
      minQuantity: true,
      maxQuantity: true,
      price: true,
      freightMode: true,
    },
  },

  attributeValues: {
    select: {
      attributeValueId: true,
      priceModifier: true,
      attributeValue: {
        select: {
          id: true,
          attributeId: true,
        },
      },
    },
  },

  productVariants: {
    select: {
      id: true,
      price: true,

      priceTiers: {
        select: {
          minQuantity: true,
          maxQuantity: true,
          price: true,
          freightMode: true,
        },
      },

      attributeValues: {
        select: {
          attributeValueId: true,
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

type QuotationProduct = Prisma.ProductGetPayload<{
  select: typeof quotationProductSelect;
}>;

export function calculateQuotationCatalogUnitPrice(
  product: QuotationProduct,
  variantId: string | null,
  selectedAttributes: Record<string, unknown> = {},
  quantity: number,
): number {
  const attributes = new Map<
    string,
    {
      attributeId: string;
      values: {
        valueId: string;
        priceModifier: number;
      }[];
    }
  >();

  for (const attribute of product.attributeValues) {
    const attributeId = attribute.attributeValue.attributeId;

    if (!attributes.has(attributeId)) {
      attributes.set(attributeId, {
        attributeId,
        values: [],
      });
    }

    attributes.get(attributeId)!.values.push({
      valueId: attribute.attributeValueId,
      priceModifier: Number(attribute.priceModifier ?? 0),
    });
  }

  const pricingProduct = {
    basePrice: Number(product.basePrice ?? 0),

    priceTiers: product.priceTiers.map((tier) => ({
      minQuantity: tier.minQuantity,
      maxQuantity: tier.maxQuantity,
      price: Number(tier.price),
      freightMode: tier.freightMode,
    })),

    availableAttributes: Array.from(attributes.values()),
  };

  const matchedVariant = product.productVariants.find(
    (variant) => variant.id === variantId,
  );

  const pricingVariant = matchedVariant
    ? {
        id: matchedVariant.id,
        price: Number(matchedVariant.price ?? 0),

        combinationIds: matchedVariant.attributeValues.map(
          (value) => value.attributeValueId,
        ),

        priceTiers: matchedVariant.priceTiers.map((tier) => ({
          minQuantity: tier.minQuantity,
          maxQuantity: tier.maxQuantity,
          price: Number(tier.price),
          freightMode: tier.freightMode,
        })),
      }
    : null;

  const selections: Record<string, string | string[]> = {};

  for (const [attributeId, value] of Object.entries(selectedAttributes || {})) {
    if (typeof value === "string") {
      selections[attributeId] = value;
    } else if (Array.isArray(value)) {
      selections[attributeId] = value.filter(
        (id): id is string => typeof id === "string",
      );
    }
  }

  const pricing = calculateCatalogPrice(
    pricingProduct,
    pricingVariant,
    selections,
    quantity,
  );

  if (!Number.isFinite(pricing.unitPrice) || pricing.unitPrice < 0) {
    throw new ApiError(
      `Invalid catalog price for product: ${product.name}`,
      400,
    );
  }

  return pricing.unitPrice;
}

// ==========================================
// QUOTATION OFFERED TIER PRICING
// ==========================================
interface QuotationPriceTier {
  minQuantity: number;
  maxQuantity?: number | null;
  unitPrice: number;
}

export function resolveQuotationUnitPrice(
  tiers: QuotationPriceTier[],
  quantity: number,
  fallbackPrice: number,
  isManualProduct: boolean,
): number {
  const pricedTiers = tiers
    .filter((tier) =>
      isManualProduct
        ? Number(tier.unitPrice) > 0
        : Number(tier.unitPrice) >= 0,
    )
    .sort((a, b) => a.minQuantity - b.minQuantity);

  const matchedTier = pricedTiers.find(
    (tier) =>
      quantity >= tier.minQuantity &&
      (tier.maxQuantity == null || quantity <= tier.maxQuantity),
  );

  if (matchedTier) {
    return Number(matchedTier.unitPrice);
  }

  if (isManualProduct && pricedTiers.length > 0) {
    throw new ApiError(
      `Quantity ${quantity} di luar rentang harga tier. Minimum ${pricedTiers[0].minQuantity} pcs.`,
      400,
    );
  }

  return fallbackPrice;
}
