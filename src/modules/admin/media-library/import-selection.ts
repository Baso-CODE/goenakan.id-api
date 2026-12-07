import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "../../../utils/api-error";
import type { ImportMetadata } from "./import-preview-policy";

// Ephemeral signing key: tokens never survive restarts or cross replicas.
// No new environment secrets, tables or persisted preview sessions.
const key = randomBytes(32);
const TTL_MS = 10 * 60 * 1000;
export const MAX_IMPORT_BATCH = 5;
type Selection = { version: 1; userId: string; publicId: string; fingerprint: string; expiresAt: number };
function invalid(): never { throw new ApiError("Invalid or expired import selection; refresh preview", 400); }
function user(id: string) { if (typeof id !== "string" || !id || id.length > 191) throw new ApiError("Unauthorized", 401); }
export function metadataFingerprint(m: ImportMetadata) {
  return createHash("sha256").update(JSON.stringify([m.assetId, m.publicId, m.url, m.originalName, m.format, m.bytes, m.width, m.height, m.altText])).digest("hex");
}
export function issueSelection(userId: string, metadata: ImportMetadata, now = Date.now()) {
  user(userId);
  const payload: Selection = { version: 1, userId, publicId: metadata.publicId, fingerprint: metadataFingerprint(metadata), expiresAt: now + TTL_MS };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return encoded + "." + createHmac("sha256", key).update(encoded).digest("base64url");
}
export function readSelection(token: unknown, userId: string, now = Date.now()): Selection {
  user(userId);
  if (typeof token !== "string" || token.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) invalid();
  const [encoded, signature] = token.split(".");
  const expected = createHmac("sha256", key).update(encoded).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || actual.toString("base64url") !== signature) invalid();
  let data: Selection;
  try { data = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { return invalid(); }
  if (!data || data.version !== 1 || data.userId !== userId || typeof data.publicId !== "string" || !data.publicId || data.publicId.length > 255 || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(data.publicId) || typeof data.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(data.fingerprint) || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= now || data.expiresAt > now + TTL_MS) invalid();
  return data;
}
export function parseImportRequest(body: unknown, userId: string) {
  user(userId);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("Invalid import body", 400);
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some(k => k !== "confirmReviewed" && k !== "selectionTokens") || input.confirmReviewed !== true || !Array.isArray(input.selectionTokens) || input.selectionTokens.length < 1 || input.selectionTokens.length > MAX_IMPORT_BATCH) throw new ApiError("Confirm manual review and select 1 to 5 preview images", 400);
  const selected = input.selectionTokens.map(t => readSelection(t, userId));
  if (new Set(selected.map(s => s.publicId.toLowerCase())).size !== selected.length) throw new ApiError("Duplicate import selection", 400);
  return selected;
}
