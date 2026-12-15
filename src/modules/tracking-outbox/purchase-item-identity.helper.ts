/** Shared catalog identity for new GA4 and Meta purchase payloads. */
export type PurchaseItemIdentityInput = {
  productId?: string | null;
  variantId?: string | null;
};

function normalizeCatalogId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function resolvePurchaseItemIdentity(input: PurchaseItemIdentityInput) {
  const productId = normalizeCatalogId(input.productId);
  const variantId = normalizeCatalogId(input.variantId);
  const itemId = productId ?? variantId;
  return itemId ? { itemId, productId, variantId } : null;
}
