import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { resolvePurchaseItemIdentity } from "./purchase-item-identity.helper";

export type MetaUserData = {
  em?: string[];
  ph?: string[];
  external_id?: string[];
  fbp?: string;
  fbc?: string;
  client_ip_address?: string;
  client_user_agent?: string;
};
export interface MetaPurchaseInput {
  orderNumber: string;
  paidAt: Date;
  amount: number | string | { toString(): string };
  currency: string;
  actionSource: "website" | "chat";
  isTestTransaction: boolean;
  items: Array<{ productId?: string | null; variantId?: string | null; quantity: number }>;
  email?: unknown;
  phone?: unknown;
  clientId?: unknown;
  fbp?: unknown;
  fbc?: unknown;
  fbclid?: unknown;
  clickAt?: Date | number | null;
  clientIp?: unknown;
  userAgent?: unknown;
  eventSourceUrl?: unknown;
}
export interface MetaPurchaseEvent {
  event_name: "Purchase";
  event_id: string;
  event_time: number;
  action_source: "website" | "chat";
  event_source_url?: string;
  user_data: MetaUserData;
  custom_data: {
    value: number;
    currency: "IDR";
    order_id: string;
    content_type: "product";
    contents: Array<{ id: string; quantity: number }>;
  };
}
/** Internal envelope; test classification is persisted independently of mutable env. */
export interface MetaPurchasePayload {
  isTestTransaction: boolean;
  event: MetaPurchaseEvent;
}

function cleanString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text && text.length <= max && !/[\x00-\x1f\x7f]/.test(text) ? text : undefined;
}
export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
export function normalizeMetaEmail(value: unknown): string | undefined {
  const email = cleanString(value, 254)?.toLowerCase();
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}
export function normalizeMetaPhone(value: unknown): string | undefined {
  const raw = cleanString(value, 80);
  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) return undefined;
  let digits = raw.replace(/\D/g, "");
  if (!raw.startsWith("+") && digits.startsWith("00")) digits = digits.slice(2);
  // Local Indonesian numbers: 08... -> 628... . Preserve explicit international codes.
  if (!raw.startsWith("+") && digits.startsWith("08")) digits = `62${digits.slice(1)}`;
  return /^[1-9]\d{7,14}$/.test(digits) && !/^(\d)\1+$/.test(digits) ? digits : undefined;
}
export function normalizeMetaCookie(value: unknown, kind: "fbp" | "fbc"): string | undefined {
  const text = cleanString(value, 2048);
  if (!text) return undefined;
  const pattern = kind === "fbp" ? /^fb\.\d+\.\d{13}\.\d+$/ : /^fb\.\d+\.\d{13}\.[A-Za-z0-9_.~-]+$/;
  return pattern.test(text) ? text : undefined;
}
/** Never invent a click time or alter fbclid case. */
export function resolveMetaFbc(fbc: unknown, fbclid: unknown, clickAt?: Date | number | null): string | undefined {
  const existing = normalizeMetaCookie(fbc, "fbc");
  if (existing) return existing;
  const clickId = cleanString(fbclid, 1900);
  const ms = clickAt instanceof Date ? clickAt.getTime() : clickAt;
  if (!clickId || !/^[A-Za-z0-9_.~-]+$/.test(clickId) || typeof ms !== "number" || !Number.isSafeInteger(ms) || !/^\d{13}$/.test(String(ms))) return undefined;
  return `fb.1.${ms}.${clickId}`;
}
export function sanitizeMetaSourceUrl(value: unknown): string | undefined {
  const text = cleanString(value, 2048);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
    // Do not forward query parameters or fragments containing contact data or tokens.
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return undefined; }
}
export function hasMetaMatchSignal(data: MetaUserData): boolean {
  return Boolean(data.em?.length || data.ph?.length || data.external_id?.length || data.fbp || data.fbc || data.client_ip_address);
}
export function buildMetaPurchase(input: MetaPurchaseInput): MetaPurchasePayload | null {
  const orderNumber = cleanString(input.orderNumber, 150);
  const paidMs = input.paidAt instanceof Date ? input.paidAt.getTime() : NaN;
  const value = Number(input.amount);
  if (!orderNumber || !Number.isFinite(paidMs) || paidMs <= 0 || input.amount == null || String(input.amount).trim() === "" || !Number.isFinite(value) || value < 0 || input.currency !== "IDR" || typeof input.isTestTransaction !== "boolean" || !["website", "chat"].includes(input.actionSource)) return null;
  const contents: MetaPurchaseEvent["custom_data"]["contents"] = [];
  for (const item of input.items) {
    const identity = resolvePurchaseItemIdentity(item);
    if (!identity) continue;
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) return null;
    contents.push({ id: identity.itemId, quantity: item.quantity });
  }
  const email = normalizeMetaEmail(input.email);
  const phone = normalizeMetaPhone(input.phone);
  const clientId = cleanString(input.clientId, 512);
  const fbp = normalizeMetaCookie(input.fbp, "fbp");
  const fbc = resolveMetaFbc(input.fbc, input.fbclid, input.clickAt);
  const ip = cleanString(input.clientIp, 64);
  const ua = cleanString(input.userAgent, 2048);
  const sourceUrl = sanitizeMetaSourceUrl(input.eventSourceUrl);
  if (input.actionSource === "website" && (!ua || !sourceUrl)) return null;
  const user_data: MetaUserData = {
    ...(email ? { em: [sha256(email)] } : {}),
    ...(phone ? { ph: [sha256(phone)] } : {}),
    ...(clientId ? { external_id: [sha256(clientId)] } : {}),
    ...(fbp ? { fbp } : {}),
    ...(fbc ? { fbc } : {}),
    ...(ip && isIP(ip) ? { client_ip_address: ip } : {}),
    ...(ua ? { client_user_agent: ua } : {}),
  };
  if (!hasMetaMatchSignal(user_data)) return null;
  return {
    isTestTransaction: input.isTestTransaction,
    event: {
      event_name: "Purchase", event_id: orderNumber,
      event_time: Math.floor(paidMs / 1000), action_source: input.actionSource,
      ...(input.actionSource === "website" && sourceUrl ? { event_source_url: sourceUrl } : {}),
      user_data,
      custom_data: { value, currency: "IDR", order_id: orderNumber, content_type: "product", contents },
    },
  };
}
