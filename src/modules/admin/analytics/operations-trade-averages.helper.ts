import { round, type DateRange } from "./analytics.helper";
import { verifiedCountryCode } from "./operations-country-reference";

type Product = {id: string; quantity: number};
type Production = {
  orderProductId: string | null;
  step: number;
  quantity: number;
  status: string;
  startDate: Date | null;
  endDate: Date | null;
  vendor: {country: string | null} | null;
};
type Shipment = {
  type: string;
  status: string;
  step: number;
  departureDate: Date | null;
  arrivalDate: Date | null;
  items: {orderProductId: string; quantity: number}[];
};
export type TradeOrder = {
  id: string;
  dateOrder: Date;
  status: string;
  client: {
    type: string;
    b2b: {country: string | null} | null;
    b2c: {country: string | null} | null;
  } | null;
  webOrder: {shippingAddress: unknown} | null;
  products: Product[];
  productionTrackers: Production[];
  purchaseOrderItems: {purchaseOrder: {vendor: {country: string | null} | null}}[];
  shipments: Shipment[];
};
export type TradeCategory = "EXPORT" | "MERCHANTING" | "DOMESTIC_CUSTOMER" | "UNCLASSIFIED";
const DAY_MS = 86_400_000;

export function resolveTradeCategory(order: TradeOrder): TradeCategory {
  const profile = order.client?.type === "B2B" ? order.client.b2b?.country :
    order.client?.type === "B2C" ? order.client.b2c?.country : null;
  const masterCountry = verifiedCountryCode(profile);
  const address = order.webOrder?.shippingAddress;
  const webRaw = address && typeof address === "object" && !Array.isArray(address) && "country" in address
    ? (address as {country?: unknown}).country : undefined;
  const webCountry = verifiedCountryCode(webRaw);
  // Website has a structured order snapshot; a known conflict or an explicitly
  // invalid address country is not silently reclassified from a master profile.
  if (webRaw !== undefined && webRaw !== null && webRaw !== "" && !webCountry) return "UNCLASSIFIED";
  if (masterCountry && webCountry && masterCountry !== webCountry) return "UNCLASSIFIED";
  const customer = webCountry ?? masterCountry;
  if (!customer) return "UNCLASSIFIED";
  if (customer === "ID") return "DOMESTIC_CUSTOMER";

  // Product/production supplier evidence only. Shipment.vendor can be a
  // courier, so it is deliberately NOT used to infer merchanting/export.
  const vendors = [
    ...order.productionTrackers.map(row => row.vendor?.country),
    ...order.purchaseOrderItems.map(row => row.purchaseOrder.vendor?.country),
  ].map(verifiedCountryCode);
  if (!vendors.length || vendors.some(code => code === null)) return "UNCLASSIFIED";
  if (vendors.every(code => code === "ID")) return "EXPORT";
  if (vendors.every(code => code !== "ID")) return "MERCHANTING";
  return "UNCLASSIFIED"; // mixed Indonesian/foreign supply
}

/** Verify final recorded step quantity separately for every order product.
 * No summing quantities across repeated shipment or production steps. */
function coversFinalStep(products: readonly Product[], movements: readonly {productId: string | null; step: number; quantity: number}[]) {
  if (!products.length || !movements.length) return false;
  const expected = new Map(products.map(row => [row.id, row.quantity]));
  const final = new Map<string, {step: number; quantity: number}>();
  for (const movement of movements) {
    if (!movement.productId || !expected.has(movement.productId) ||
        !Number.isSafeInteger(movement.step) || movement.step < 1 ||
        !Number.isSafeInteger(movement.quantity) || movement.quantity <= 0) return false;
    const previous = final.get(movement.productId);
    if (!previous || movement.step > previous.step) final.set(movement.productId, {step: movement.step, quantity: movement.quantity});
    else if (movement.step === previous.step) previous.quantity += movement.quantity;
  }
  return products.every(row => Number.isSafeInteger(row.quantity) && row.quantity > 0 && final.get(row.id)?.quantity === row.quantity);
}

function elapsedSpan(pairs: readonly {start: Date | null; end: Date | null}[], cutoff: Date): number | null {
  if (!pairs.length) return null;
  let earliest = Infinity, latest = -Infinity;
  for (const {start,end} of pairs) {
    const a = start?.getTime(), b = end?.getTime();
    if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || b < a || b > cutoff.getTime()) return null;
    earliest = Math.min(earliest, a);
    latest = Math.max(latest, b);
  }
  return (latest - earliest) / DAY_MS;
}

export function completedProductionDays(order: TradeOrder, cutoff: Date) {
  const rows = order.productionTrackers;
  if (!rows.length || rows.some(row => row.status !== "COMPLETED") ||
      !coversFinalStep(order.products, rows.map(row => ({productId: row.orderProductId, step: row.step, quantity: row.quantity})))) return null;
  return elapsedSpan(rows.map(row => ({start: row.startDate, end: row.endDate})), cutoff);
}
export function completedOutboundDays(order: TradeOrder, cutoff: Date) {
  const rows = order.shipments.filter(row => row.type === "OUTBOUND" && row.status !== "CANCELLED");
  if (order.status !== "COMPLETED" || !rows.length || rows.some(row => row.status !== "ARRIVED") ||
      !coversFinalStep(order.products, rows.flatMap(row => row.items.map(item => ({
        productId: item.orderProductId, step: row.step, quantity: item.quantity,
      }))))) return null;
  return elapsedSpan(rows.map(row => ({start: row.departureDate, end: row.arrivalDate})), cutoff);
}

export function calculateTradeAverages(orders: readonly TradeOrder[], period: DateRange) {
  const groups = {
    EXPORT: {orders: 0, productionCount: 0, productionDays: 0, shippingCount: 0, shippingDays: 0},
    MERCHANTING: {orders: 0, productionCount: 0, productionDays: 0, shippingCount: 0, shippingDays: 0},
  };
  const seen = new Set<string>();
  let unclassifiedOrders = 0, domesticCustomerOrders = 0;
  for (const order of orders) {
    if (seen.has(order.id) || order.status === "CANCELLED" ||
        order.dateOrder < period.start || order.dateOrder > period.end) continue;
    seen.add(order.id);
    const category = resolveTradeCategory(order);
    if (category === "UNCLASSIFIED") { unclassifiedOrders++; continue; }
    if (category === "DOMESTIC_CUSTOMER") { domesticCustomerOrders++; continue; }
    const group = groups[category];
    group.orders++;
    const production = completedProductionDays(order, period.end);
    const shipping = completedOutboundDays(order, period.end);
    if (production !== null) { group.productionCount++; group.productionDays += production; }
    if (shipping !== null) { group.shippingCount++; group.shippingDays += shipping; }
  }
  const e = groups.EXPORT, m = groups.MERCHANTING;
  const avg = (total: number, count: number) => count ? round(total / count, 1) : null;
  return {
    avgProductionExportDays: avg(e.productionDays, e.productionCount),
    avgShippingExportDays: avg(e.shippingDays, e.shippingCount),
    avgProductionMerchantingDays: avg(m.productionDays, m.productionCount),
    avgShippingMerchantingDays: avg(m.shippingDays, m.shippingCount),
    exportOrders: e.orders, merchantingOrders: m.orders,
    productionExportCount: e.productionCount, shippingExportCount: e.shippingCount,
    productionMerchantingCount: m.productionCount, shippingMerchantingCount: m.shippingCount,
    unclassifiedOrders, domesticCustomerOrders,
  };
}
export type TradeAverages = ReturnType<typeof calculateTradeAverages>;
