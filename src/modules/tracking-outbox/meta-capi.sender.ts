import { isIP } from "node:net";
import { getMetaCapiConfig, getMetaTestEventCode, isMetaCapiEnabled } from "./meta-capi-config";
import { hasMetaMatchSignal, normalizeMetaCookie, sanitizeMetaSourceUrl } from "./meta-purchase.helper";
import type { MetaPurchaseEvent, MetaUserData } from "./meta-purchase.helper";

export class MetaPermanentError extends Error {
  constructor(message: string) { super(message); this.name = "MetaPermanentError"; }
}
export const META_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
}
function text(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= max && v === v.trim() && !/[\x00-\x1f\x7f]/.test(v);
}
function invalid(): never { throw new MetaPermanentError("Invalid Meta purchase payload"); }

/** Validate and whitelist the persisted envelope again before sending it. */
export function validateMetaPurchasePayload(input: unknown, now = Date.now()) {
  const envelope = record(input);
  const e = record(envelope?.event);
  const u = record(e?.user_data);
  const c = record(e?.custom_data);
  if (!envelope || typeof envelope.isTestTransaction !== "boolean" || !e || !u || !c || e.event_name !== "Purchase" || !text(e.event_id, 150) || (e.action_source !== "website" && e.action_source !== "chat")) return invalid();
  const eventTime = e.event_time;
  if (typeof eventTime !== "number" || !Number.isSafeInteger(eventTime) || eventTime <= 0 || !Number.isFinite(now)) return invalid();
  const age = Math.floor(now / 1000) - eventTime;
  if (age > META_MAX_AGE_SECONDS) throw new MetaPermanentError("Meta event_time older than 7 days");
  if (age < 0) throw new MetaPermanentError("Meta event_time is in the future");
  const userData: MetaUserData = {};
  for (const key of ["em", "ph", "external_id"] as const) {
    const field = u[key];
    if (field === undefined) continue;
    if (!Array.isArray(field) || field.length !== 1 || typeof field[0] !== "string" || !/^[a-f0-9]{64}$/.test(field[0])) return invalid();
    userData[key] = [field[0]];
  }
  for (const key of ["fbp", "fbc"] as const) {
    if (u[key] === undefined) continue;
    const value = normalizeMetaCookie(u[key], key);
    if (!value) return invalid();
    userData[key] = value;
  }
  if (u.client_ip_address !== undefined) {
    if (!text(u.client_ip_address, 64) || !isIP(u.client_ip_address)) return invalid();
    userData.client_ip_address = u.client_ip_address;
  }
  if (u.client_user_agent !== undefined) {
    if (!text(u.client_user_agent, 2048)) return invalid();
    userData.client_user_agent = u.client_user_agent;
  }
  if (!hasMetaMatchSignal(userData)) return invalid();
  const sourceUrl = sanitizeMetaSourceUrl(e.event_source_url);
  if (e.action_source === "website" && (!sourceUrl || !userData.client_user_agent)) return invalid();
  if (typeof c.value !== "number" || !Number.isFinite(c.value) || c.value < 0 || c.currency !== "IDR" || c.order_id !== e.event_id || c.content_type !== "product" || !Array.isArray(c.contents)) return invalid();
  const contents: MetaPurchaseEvent["custom_data"]["contents"] = [];
  for (const raw of c.contents) {
    const item = record(raw);
    if (!item || !text(item.id, 512) || typeof item.quantity !== "number" || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) return invalid();
    contents.push({ id: item.id, quantity: item.quantity });
  }
  const event: MetaPurchaseEvent = {
    event_name: "Purchase", event_id: e.event_id, event_time: eventTime,
    action_source: e.action_source,
    ...(e.action_source === "website" && sourceUrl ? { event_source_url: sourceUrl } : {}),
    user_data: userData,
    custom_data: { value: c.value, currency: "IDR", order_id: e.event_id, content_type: "product", contents },
  };
  return { isTestTransaction: envelope.isTestTransaction, event };
}

export async function sendMetaPurchase(payload: unknown, fetcher: typeof fetch = fetch): Promise<void> {
  if (!isMetaCapiEnabled()) throw new Error("Meta CAPI is disabled");
  const validated = validateMetaPurchasePayload(payload);
  const testCode = validated.isTestTransaction ? getMetaTestEventCode() : undefined;
  // A queued test must NEVER become a real event if configuration changes.
  if (validated.isTestTransaction && !testCode) throw new MetaPermanentError("Meta test event skipped: test code unavailable");
  const config = getMetaCapiConfig();
  let response: Response;
  try {
    response = await fetcher(`https://graph.facebook.com/${config.version}/${config.pixelId}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
      body: JSON.stringify({ data: [validated.event], ...(testCode ? { test_event_code: testCode } : {}) }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Do not log the underlying fetch error, request, token, URL parameters or user data.
    throw new Error("Meta CAPI network request failed");
  }
  if (!response.ok) throw new Error(`Meta CAPI HTTP ${response.status}`);
  let result: Record<string, unknown> | null;
  try { result = record(await response.json()); } catch { throw new Error("Meta CAPI invalid response"); }
  if (!result || result.error || result.events_received !== 1) throw new Error("Meta CAPI purchase receipt not confirmed");
}
