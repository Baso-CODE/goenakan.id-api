import type { Prisma } from "@prisma/client";

import { buildGA4Purchase } from "./ga4-purchase.helper";

import { hasExistingGA4Purchase } from "./ga4-purchase-idempotency.helper";

import {
  isWithinGA4EventWindow,
  resolveCrmWhatsappAttribution,
} from "./whatsapp-attribution.helper";

interface EnqueueWhatsappPurchaseInput {
  orderId: string;
  invoiceId: number;
  paidAt: Date;
}

export async function enqueueWhatsappPurchase(
  tx: Prisma.TransactionClient,
  input: EnqueueWhatsappPurchaseInput,
): Promise<void> {
  // ==========================================
  // 1. VALIDATE EVENT TIMESTAMP
  // ==========================================
  if (!isWithinGA4EventWindow(input.paidAt)) {
    console.info(
      `[GA4 WA PURCHASE SKIPPED] ${input.orderId}: invalid timestamp`,
    );

    return;
  }

  // ==========================================
  // 2. GET SALES ORDER
  // ==========================================
  const order = await tx.order.findUnique({
    where: {
      id: input.orderId,
    },

    select: {
      id: true,
      orderNumber: true,
      clientId: true,
      createdAt: true,

      currencyCode: true,
      totalAmount: true,

      salesCategory: true,
      status: true,
      isTest: true,

      webOrderId: true,

      purchaseChannel: {
        select: {
          slug: true,
        },
      },

      products: {
        select: {
          productId: true,
          variantId: true,
          quantity: true,
          unitPrice: true,
          customization: true,

          product: {
            select: {
              name: true,
            },
          },
        },
      },
    },
  });

  if (!order) {
    return;
  }

  // ==========================================
  // 3. VALIDATE TRANSACTION SOURCE
  // ==========================================
  if (
    order.salesCategory !== "SALES" ||
    order.status === "CANCELLED" ||
    order.purchaseChannel?.slug !== "whatsapp" ||
    order.webOrderId
  ) {
    return;
  }

  if (order.currencyCode !== "IDR") {
    console.info(`[GA4 WA PURCHASE SKIPPED] ${order.id}: non-IDR`);

    return;
  }

  const orderNumber = order.orderNumber?.trim();

  if (!orderNumber) {
    console.warn(
      `[GA4 WA PURCHASE SKIPPED] ${order.id}: order number unavailable`,
    );

    return;
  }

  // Nilai seluruh order.
  // Bukan nominal invoice DP/cicilan.
  const value = Number(order.totalAmount);

  if (!Number.isFinite(value) || value < 0) {
    return;
  }

  // ==========================================
  // 4. CHECK PURCHASE IDEMPOTENCY
  // ==========================================
  const purchaseAlreadyExists = await hasExistingGA4Purchase(tx, {
    orderId: order.id,
    orderNumber,
  });

  if (purchaseAlreadyExists) {
    console.info(
      `[GA4 WA PURCHASE SKIPPED] ${orderNumber}: purchase already exists`,
    );

    return;
  }

  // ==========================================
  // 5. RESOLVE CRM ATTRIBUTION
  // ==========================================
  const crmAttribution = await resolveCrmWhatsappAttribution(
    tx,
    order.clientId,
    order.createdAt,
  );

  if (!crmAttribution?.attribution) {
    console.info(
      `[GA4 WA PURCHASE SKIPPED] ${orderNumber}: no valid WhatsApp attribution`,
    );

    return;
  }

  // ==========================================
  // 6. BUILD PURCHASE PAYLOAD
  // ==========================================
  const payload = buildGA4Purchase({
    invoiceId: input.invoiceId,

    orderNumber,

    amount: order.totalAmount,

    // Internal order tidak memiliki field
    // shipping terpisah seperti WebOrder.
    shipping: null,

    currency: "IDR",

    attribution: crmAttribution.attribution,

    paidAt: input.paidAt,

    isTestTransaction: order.isTest && !orderNumber.startsWith("TEST-"),

    items: order.products.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,

      productName: item.product.name,

      quantity: item.quantity,
      price: item.unitPrice,

      customization: item.customization,
    })),
  });

  if (!payload) {
    console.warn(
      `[GA4 WA PURCHASE SKIPPED] ${orderNumber}: invalid purchase payload`,
    );

    return;
  }

  // ==========================================
  // 7. SET WHATSAPP PURCHASE CHANNEL
  // ==========================================
  const purchaseEvent = payload.events[0];

  if (!purchaseEvent) {
    return;
  }

  purchaseEvent.params.purchase_channel = "whatsapp";

  // Jangan mengirim nominal shipping fiktif.
  delete purchaseEvent.params.shipping;

  // ==========================================
  // 8. INSERT TRACKING OUTBOX
  // ==========================================
  const inserted = await tx.trackingOutbox.createMany({
    data: [
      {
        eventKey: `${orderNumber}:purchase`,

        eventName: "purchase",
        destination: "GA4",

        payload: payload as Prisma.InputJsonValue,

        status: "PENDING",
        retryCount: 0,
        maxRetries: 5,

        nextRetryAt: new Date(),
      },
    ],

    skipDuplicates: true,
  });

  if (inserted.count === 1) {
    console.info(`[GA4 WA PURCHASE CREATED] ${orderNumber}`);
  }
}
