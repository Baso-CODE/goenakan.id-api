import type { Prisma } from "@prisma/client";
import { isIP } from "node:net";
import { isMetaCapiEnabled } from "./meta-capi-config";
import { sanitizeMetaSourceUrl } from "./meta-purchase.helper";
import { enqueueMetaPurchase } from "./meta-purchase-outbox.helper";

const KEY = "_server_meta_checkout";
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s && s.length <= max && !/[\x00-\x1f\x7f]/.test(s) ? s : undefined;
}
export interface CheckoutRequestContext {
  ip?: string;
  userAgent?: string;
  origin?: string;
  referer?: string;
}
function checkoutUrl(value: unknown, origin?: string): string | undefined {
  const safe = sanitizeMetaSourceUrl(value);
  if (!safe) return undefined;
  const url = new URL(safe);
  if (!/^\/(?:en\/|id\/)?checkout\/?$/.test(url.pathname)) return undefined;
  const live = url.protocol === "https:" && !url.port && ["goenakan.id", "www.goenakan.id"].includes(url.hostname);
  const local = process.env.NODE_ENV !== "production" && process.env.MIDTRANS_IS_PRODUCTION !== "true" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!live && !local) return undefined;
  if (origin && origin !== url.origin) return undefined;
  return safe;
}
/** Preserve existing GA4 attribution; never accept server context from the body. */
export function captureWebsiteMetaAttribution(value: unknown, request?: CheckoutRequestContext): Record<string, unknown> {
  const { [KEY]: _untrusted, event_source_url: source, ...attribution } = record(value);
  const isTestTransaction = process.env.MIDTRANS_IS_PRODUCTION !== "true";
  if (!isMetaCapiEnabled() || !request) return { ...attribution, [KEY]: { isTestTransaction } };
  const ip = clean(request.ip, 64);
  const userAgent = clean(request.userAgent, 2048);
  const sourceUrl = checkoutUrl(source, request.origin) ?? checkoutUrl(request.referer, request.origin);
  return {
    ...attribution,
    [KEY]: {
      isTestTransaction,
      ...(ip && isIP(ip) ? { clientIp: ip } : {}),
      ...(userAgent ? { userAgent } : {}),
      ...(sourceUrl ? { eventSourceUrl: sourceUrl } : {}),
    },
  };
}
/** Do not return server-captured metadata from customer-facing order APIs. */
export function hideWebsiteMetaContext<T extends { attribution: unknown }>(order: T): T {
  if (!order.attribution || typeof order.attribution !== "object" || Array.isArray(order.attribution)) return order;
  const { [KEY]: _private, ...attribution } = record(order.attribution);
  return { ...order, attribution };
}
interface WebsiteOrderSnapshot {
  orderNumber: string;
  attribution: unknown;
  subtotal: number | string | { toString(): string };
  currencyCode?: string | null;
  guestEmail?: string | null;
  guestPhone?: string | null;
  items: Array<{ productId?: string | null; variantId?: string | null; quantity: number }>;
}
export async function enqueueWebsiteMetaPurchase(tx: Prisma.TransactionClient, input: {
  webOrder: WebsiteOrderSnapshot;
  clientId: string;
  paidAt: Date;
  currencyCode: string;
  orderIsTest?: boolean;
}) {
  if (!isMetaCapiEnabled()) return "disabled";
  const { webOrder, paidAt } = input;
  if (input.currencyCode !== "IDR" || (webOrder.currencyCode ?? "IDR") !== "IDR") return "invalid";
  const attribution = record(webOrder.attribution);
  const context = record(attribution[KEY]);
  // Legacy orders without trusted checkout context cannot safely send website events.
  if (typeof context.isTestTransaction !== "boolean") return "invalid";
  const click = [record(attribution.last), record(attribution.first)].find(visit => {
    const params = record(visit.params);
    const ms = typeof visit.timestamp === "string" ? Date.parse(visit.timestamp) : NaN;
    return typeof params.fbclid === "string" && Number.isFinite(ms) && ms <= paidAt.getTime();
  });
  const result = await enqueueMetaPurchase(tx, {
    orderNumber: webOrder.orderNumber,
    paidAt,
    amount: webOrder.subtotal,
    currency: "IDR",
    actionSource: "website",
    isTestTransaction: context.isTestTransaction || input.orderIsTest === true || process.env.MIDTRANS_IS_PRODUCTION !== "true",
    items: webOrder.items,
    email: webOrder.guestEmail,
    phone: webOrder.guestPhone,
    clientId: input.clientId,
    fbp: attribution.fbp,
    fbc: attribution.fbc,
    fbclid: record(click?.params).fbclid,
    clickAt: click && typeof click.timestamp === "string" ? Date.parse(click.timestamp) : undefined,
    clientIp: context.clientIp,
    userAgent: context.userAgent,
    eventSourceUrl: context.eventSourceUrl,
  });
  // Never log contact information, cookie values or payloads.
  if (result === "invalid") console.warn("[META WEBSITE PURCHASE] skipped: invalid checkout metadata or payload");
  return result;
}
