import { createHash, timingSafeEqual } from "node:crypto";

// Midtrans Snap currently charges integer IDR. Never accept blurred totals
// (including rounding a previously stored fractional order at payment time).
export function parseRupiah(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string" || !/^\d{1,16}(?:\.0{1,30})?$/.test(value)) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

export function storedRupiah(value: unknown): number | null {
  if (value !== null && typeof value === "object") {
    try { return parseRupiah(String(value)); } catch { return null; }
  }
  return parseRupiah(value);
}

export function checkoutUnitRupiah(value: number): number | null {
  // Round once per unit, before persisting any totals, to match the provider.
  if (!Number.isFinite(value) || value < 0) return null;
  return parseRupiah(Math.round(value));
}

type Snapshot = {
  currencyCode: string | null;
  subtotal: unknown;
  shippingCost: unknown;
  taxAmount: unknown;
  totalAmount: unknown;
  items: ReadonlyArray<{
    productId: string;
    productName: string;
    price: unknown;
    quantity: number;
    total: unknown;
  }>;
};

export function paymentSnapshot(order: Snapshot) {
  if ((order.currencyCode ?? "IDR") !== "IDR" || !order.items.length) return null;
  const subtotal = storedRupiah(order.subtotal);
  const shipping = storedRupiah(order.shippingCost ?? 0);
  const tax = storedRupiah(order.taxAmount ?? 0);
  const amount = storedRupiah(order.totalAmount);
  if (subtotal === null || shipping === null || tax === null || amount === null || amount <= 0) return null;
  let sum = 0;
  const itemDetails: Array<{id: string; price: number; quantity: number; name: string}> = [];
  for (const item of order.items) {
    const price = storedRupiah(item.price);
    const quantity = item.quantity;
    if (price === null || !Number.isSafeInteger(quantity) || quantity <= 0) return null;
    const total = price * quantity;
    if (!Number.isSafeInteger(total) || total !== storedRupiah(item.total)) return null;
    sum += total;
    if (!Number.isSafeInteger(sum)) return null;
    itemDetails.push({ id: item.productId, price, quantity, name: item.productName.substring(0, 50) });
  }
  if (sum !== subtotal || sum + shipping + tax !== amount) return null;
  if (shipping > 0) itemDetails.push({ id: "SHIPPING-FEE", price: shipping, quantity: 1, name: "Ongkos Kirim" });
  if (tax > 0) itemDetails.push({ id: "TAX-FEE", price: tax, quantity: 1, name: "Pajak" });
  return { amount, itemDetails };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

const validOrderId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_.~-]{1,50}$/.test(value);

// The signature covers only the exact raw order ID, status code and gross
// amount string. Never infer payment status from other webhook body fields.
export function signedNotificationOrderId(raw: unknown, secret: string): string | null {
  const body = record(raw);
  if (!body || !secret || !validOrderId(body.order_id) ||
      typeof body.status_code !== "string" || !/^\d{3}$/.test(body.status_code) ||
      typeof body.gross_amount !== "string" || parseRupiah(body.gross_amount) === null ||
      typeof body.signature_key !== "string" || !/^[a-fA-F0-9]{128}$/.test(body.signature_key)) return null;
  const expected = createHash("sha512")
    .update(body.order_id + body.status_code + body.gross_amount + secret, "utf8")
    .digest();
  return timingSafeEqual(expected, Buffer.from(body.signature_key, "hex")) ? body.order_id : null;
}

export function verifiedMidtransStatus(raw: unknown, orderId: string) {
  const body = record(raw);
  if (!body || body.order_id !== orderId ||
      typeof body.status_code !== "string" || !/^\d{3}$/.test(body.status_code) ||
      typeof body.transaction_id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(body.transaction_id) ||
      typeof body.transaction_status !== "string" || !/^[a-z_]{1,40}$/.test(body.transaction_status) ||
      typeof body.payment_type !== "string" || !/^[a-zA-Z0-9_-]{1,50}$/.test(body.payment_type) ||
      (body.currency !== undefined && body.currency !== "IDR") ||
      (body.fraud_status !== undefined && typeof body.fraud_status !== "string")) return null;
  const amount = parseRupiah(body.gross_amount);
  if (amount === null || amount <= 0) return null;
  const status = body.transaction_status;
  const fraud = body.fraud_status;
  const paid = body.status_code === "200" &&
    ((status === "settlement" && (fraud === undefined || fraud === "accept")) ||
     (status === "capture" && fraud === "accept"));
  return { amount, transactionId: body.transaction_id, status, paymentType: body.payment_type, fraud, paid };
}

// Cart and checkout must resolve the same literal catalog label. Accept the
// legacy clean label before a pipe-delimited suffix, never free substring matches.
export async function lookupCheckoutAttribute<T>(
  value: string,
  find: (filter: { equals: string } | { startsWith: string }) => Promise<T | null>,
): Promise<T | null> {
  const exact = await find({ equals: value });
  if (exact || value.includes("|")) return exact;
  return find({ startsWith: value + "|" });
}
