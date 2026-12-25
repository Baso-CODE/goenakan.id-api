import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/api-error";

export function parseCorsOrigins(raw: string | undefined, production: boolean): Set<string> {
  if (!raw?.trim()) throw new Error("CORS_ORIGIN must contain explicit origins");
  const origins = new Set<string>();
  for (const entry of raw.split(",")) {
    const value = entry.trim();
    let url: URL;
    try { url = new URL(value); }
    catch { throw new Error("Invalid CORS_ORIGIN configuration"); }
    if (url.username || url.password || url.search || url.hash || url.hostname.includes("*") ||
        url.pathname !== "/" || !["https:", "http:"].includes(url.protocol) ||
        (production && url.protocol !== "https:") ||
        value !== url.origin && value !== url.origin + "/") {
      throw new Error("Invalid CORS_ORIGIN configuration");
    }
    origins.add(url.origin);
  }
  return origins;
}

export function corsOriginDecision(allowed: ReadonlySet<string>, origin: string | undefined): boolean {
  if (origin === undefined) return false; // server-to-server requests do not need CORS response headers
  if (!allowed.has(origin)) throw new ApiError("Origin not allowed", 403);
  return true;
}

export function secretsEqual(a: string, b: string): boolean {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}

export function legacyWhatsAppAccess(configured: string | undefined, authorization: string | undefined): number {
  if (!configured || !/^[a-f0-9]{64}$/i.test(configured)) return 503;
  if (!authorization?.startsWith("Bearer ")) return 401;
  const token = authorization.slice(7);
  return /^[a-f0-9]{64}$/i.test(token) && secretsEqual(token, configured) ? 200 : 401;
}

export function requireLegacyWhatsAppToken(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "private, no-store");
  const status = legacyWhatsAppAccess(process.env.LEGACY_WHATSAPP_API_TOKEN, req.headers.authorization);
  if (status !== 200) {
    res.status(status).json({ success: false, message: status === 503 ? "Service unavailable" : "Unauthorized" });
    return;
  }
  next();
}

export function validLegacyMessage(phone: unknown, message: unknown): phone is string {
  return typeof phone === "string" && phone.length <= 40 &&
    /^\+?[0-9 ()-]+$/.test(phone) &&
    /^[0-9]{7,15}$/.test(phone.replace(/[^0-9]/g, "")) &&
    typeof message === "string" && message.trim().length > 0 && message.length <= 4096;
}

export const MAX_DECLARED_MULTIPART_BYTES = 128 * 1024 * 1024;
export function rejectOversizedMultipart(req: Request, _res: Response, next: NextFunction): void {
  if (req.is("multipart/form-data")) {
    const length = req.headers["content-length"];
    if (length && Number(length) > MAX_DECLARED_MULTIPART_BYTES) {
      next(new ApiError("Upload request too large", 413));
      return;
    }
  }
  next();
}
