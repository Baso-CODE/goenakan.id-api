import type { Prisma } from "@prisma/client";
import { isMetaCapiEnabled, shouldEnqueueMetaPurchase } from "./meta-capi-config";
import { enqueueMetaPurchase } from "./meta-purchase-outbox.helper";
import { resolveWhatsappMetaAttribution } from "./whatsapp-meta-attribution.helper";

/** Called only by the existing first-paid-invoice transaction, independently of GA4. */
export async function enqueueWhatsappMetaPurchase(tx: Prisma.TransactionClient, input: { orderId: string; paidAt: Date }) {
  if (!isMetaCapiEnabled()) return "disabled";
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true, orderNumber: true, clientId: true, createdAt: true,
      currencyCode: true, totalAmount: true, salesCategory: true, status: true,
      isTest: true, webOrderId: true, purchaseChannel: { select: { slug: true } },
      products: { select: { productId: true, variantId: true, quantity: true } },
      pic: { select: { email: true, phone: true } },
      client: { select: {
        phoneNormalized: true,
        user: { select: { email: true, phone: true } },
        b2b: { select: { email: true, phone: true } },
        b2c: { select: { phone: true } },
      } },
    },
  });
  if (!order || order.salesCategory !== "SALES" || order.status === "CANCELLED" || order.webOrderId || order.purchaseChannel?.slug !== "whatsapp" || order.currencyCode !== "IDR" || !order.orderNumber?.trim()) return "invalid";
  const orderNumber = order.orderNumber.trim();
  // Treat both explicit test flags and legacy TEST- numbers as test transactions.
  const isTestTransaction = order.isTest || /^TEST-/i.test(orderNumber);
  if (!shouldEnqueueMetaPurchase(isTestTransaction)) return "test_skipped";
  const attribution = await resolveWhatsappMetaAttribution(tx, order);
  if (!attribution) return "no_attribution";
  return enqueueMetaPurchase(tx, {
    orderNumber, paidAt: input.paidAt, amount: order.totalAmount, currency: "IDR",
    actionSource: "chat", isTestTransaction, items: order.products,
    clientId: order.clientId,
    email: order.pic?.email ?? order.client.user?.email ?? order.client.b2b?.email,
    phone: order.pic?.phone ?? order.client.phoneNormalized ?? order.client.b2c?.phone ?? order.client.user?.phone ?? order.client.b2b?.phone,
    fbp: attribution.fbp, fbc: attribution.fbc,
  });
}
