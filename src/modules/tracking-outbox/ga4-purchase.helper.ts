import { Prisma } from "@prisma/client";

import { getGA4CustomizationFields } from "./ga4-customization.helper";
import { resolvePurchaseItemIdentity } from "./purchase-item-identity.helper";

type GA4Attribution = {
  ga_client_id?: string | null;
  ga_session_id?: string | number | null;
};

type PurchaseItem = {
  productId?: string | null;
  variantId?: string | null;
  productName: string;
  quantity: number;
  price: Prisma.Decimal | string | number;
  customization?: Prisma.JsonValue | null;
};

type PurchaseInput = {
  invoiceId: number;
  orderNumber: string;
  amount: Prisma.Decimal | string | number;
  shipping: Prisma.Decimal | string | number | null;
  currency: string;
  attribution: Prisma.JsonValue | null;
  items: PurchaseItem[];
  paidAt: Date;
  isTestTransaction: boolean;
};

export function buildGA4Purchase(input: PurchaseInput) {
  const attribution =
    input.attribution &&
    typeof input.attribution === "object" &&
    !Array.isArray(input.attribution)
      ? (input.attribution as GA4Attribution)
      : null;

  const clientId = attribution?.ga_client_id;

  // Tidak boleh membuat GA client ID palsu.
  if (typeof clientId !== "string" || !/^\d+\.\d+$/.test(clientId)) {
    return null;
  }

  // ==========================================
  // BUILD PURCHASE ITEMS
  // ==========================================

  const items = input.items.flatMap((item) => {
    const identity = resolvePurchaseItemIdentity(item);
    if (!identity) return [];

    const customizationFields = getGA4CustomizationFields(item.customization);

    return [
      {
        item_id: identity.itemId,
        ...(identity.variantId ? { item_variant: identity.variantId } : {}),
        ...(identity.productId ? { item_group_id: identity.productId } : {}),
        item_name: item.productName,
        quantity: item.quantity,
        price: Number(item.price),

        ...customizationFields,
      },
    ];
  });

  // ==========================================
  // VALIDATE ITEMS
  // ==========================================

  if (
    !items.length ||
    items.some(
      (item) =>
        !item.item_id ||
        !Number.isFinite(item.price) ||
        item.price < 0 ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity <= 0,
    )
  ) {
    return null;
  }

  const value = Number(input.amount);
  const shipping = input.shipping == null ? 0 : Number(input.shipping);

  if (
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isFinite(shipping) ||
    shipping < 0
  ) {
    return null;
  }

  // ==========================================
  // BUILD GA4 PURCHASE PARAMS
  // ==========================================

  const params: Record<string, unknown> = {
    transaction_id: input.isTestTransaction
      ? `TEST-${input.orderNumber}`
      : input.orderNumber,

    currency: input.currency,
    value,
    shipping,
    items,

    engagement_time_msec: 1,
    purchase_channel: "website",
  };

  const sessionId = attribution?.ga_session_id;

  if (
    sessionId !== null &&
    sessionId !== undefined &&
    /^\d+$/.test(String(sessionId))
  ) {
    params.session_id = Number(sessionId);
  }

  return {
    client_id: clientId,

    events: [
      {
        name: "purchase",
        params,
      },
    ],
  };
}
