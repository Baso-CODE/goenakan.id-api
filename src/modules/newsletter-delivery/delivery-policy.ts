import { ApiError } from "../../utils/api-error";
export const pendingStatuses = ["PENDING", "RETRY"];
export const activeStatuses = [...pendingStatuses, "SENDING"];
export const STALE_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 3;
export function isEnabled() { return process.env.NEWSLETTER_CAMPAIGN_ENABLED === "true"; }
export function requireEnabled() { if (!isEnabled()) throw new ApiError("Campaign delivery is disabled.", 503); }
export function audienceLimit() {
  const n = Number(process.env.NEWSLETTER_CAMPAIGN_MAX_RECIPIENTS ?? 100);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new ApiError("Invalid campaign audience limit.", 503);
  return n;
}
export function delayMs() {
  const n = Number(process.env.NEWSLETTER_CAMPAIGN_INTERVAL_MS ?? 6000);
  if (!Number.isInteger(n) || n < 1000 || n > 60000) throw new Error("Invalid delivery interval.");
  return n;
}
export function eligibleWhere(locale: string) {
  return { locale, status: "SUBSCRIBED" as const, subscribedAt: { not: null }, unsubscribeTokenHash: { not: null } };
}
export function classifySmtpFailure(error: unknown, attempt: number) {
  const code = Number((error as { responseCode?: number } | null)?.responseCode);
  if (Number.isInteger(code) && code >= 400 && code < 500) {
    return { status: attempt < MAX_ATTEMPTS ? "RETRY" : "FAILED", reason: `SMTP_${code}`, nextAttemptAt: new Date(Date.now() + Math.min(60, 5 * 2 ** (attempt - 1)) * 60_000) };
  }
  if (Number.isInteger(code) && code >= 500 && code < 600) return { status: "FAILED", reason: `SMTP_${code}`, nextAttemptAt: new Date() };
  return { status: "UNKNOWN", reason: "SMTP_RESULT_UNCERTAIN", nextAttemptAt: new Date() };
}
export function parseSchedule(value: unknown, now = new Date()): Date {
  if (value === null) return now;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) throw new ApiError("Invalid scheduled time.", 400);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value || date.getTime() <= now.getTime() || date.getTime() > now.getTime() + 90 * 86400000) throw new ApiError("Schedule must be in the future, within 90 days.", 400);
  return date;
}
