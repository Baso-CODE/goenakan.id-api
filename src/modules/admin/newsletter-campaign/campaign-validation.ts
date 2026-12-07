import { ApiError } from "../../../utils/api-error";
import { parseNewsletterImageId } from "./newsletter-image";

export type ContentKind = "campaign" | "template";
export type NewsletterLocale = "id" | "en";

export function parseLocale(value: unknown): NewsletterLocale {
  if (value === "id" || value === "en") return value;
  throw new ApiError("Invalid language.", 400);
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError("Invalid request body.", 400);
  }
  return value as Record<string, unknown>;
}

export function parseVersion(input: unknown): number {
  const { version } = objectBody(input);
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || version >= 2147483647) {
    throw new ApiError("Invalid version. Refresh the page.", 400);
  }
  return version;
}

export function parseContent(input: unknown, update = false) {
  const data = objectBody(input);
  const keys = new Set(["name", "subject", "preheader", "body", "ctaLabel", "ctaUrl", "locale", "imageMediaAssetId", ...(update ? ["version"] : [])]);
  if (Object.keys(data).some(key => !keys.has(key))) {
    throw new ApiError("Unknown content field.", 400);
  }
  function field(key: string, max: number, required = false, multiline = false): string {
    const raw = data[key];
    if (raw === undefined && !required) return "";
    if (typeof raw !== "string" || raw.length > max) throw new ApiError(`Invalid ${key}.`, 400);
    // No control characters in subject, headers, button or URL.
    const invalid = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
    if (invalid.test(raw)) throw new ApiError(`Invalid ${key}.`, 400);
    const result = raw.trim();
    if (required && !result) throw new ApiError(`${key} is required.`, 400);
    return result;
  }
  const ctaLabel = field("ctaLabel", 80);
  const ctaUrl = field("ctaUrl", 1000);
  if (Boolean(ctaLabel) !== Boolean(ctaUrl)) throw new ApiError("CTA label and URL must both be filled or both empty.", 400);
  if (ctaUrl) {
    try {
      const url = new URL(ctaUrl);
      if (url.protocol !== "https:" || !url.hostname || url.username || url.password || /\s/.test(ctaUrl)) throw new Error();
    } catch {
      throw new ApiError("CTA URL must be an absolute HTTPS URL without credentials.", 400);
    }
  }
  return {
    name: field("name", 120, true),
    subject: field("subject", 180, true),
    preheader: field("preheader", 200),
    body: field("body", 15000, true, true),
    ctaLabel, ctaUrl,
    ...(data.imageMediaAssetId !== undefined ? { imageMediaAssetId: parseNewsletterImageId(data.imageMediaAssetId) } : {}),
    locale: parseLocale(data.locale),
  };
}
export type NewsletterContentInput = ReturnType<typeof parseContent>;

export function parseListQuery(query: Record<string, unknown>) {
  function integer(value: unknown, fallback: number, max: number) {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value)) throw new ApiError("Invalid pagination.", 400);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new ApiError("Invalid pagination.", 400);
    return n;
  }
  const search = query.search ?? "";
  if (typeof search !== "string" || search.length > 180) throw new ApiError("Invalid search.", 400);
  return {
    page: integer(query.page, 1, 100000),
    take: integer(query.take, 20, 50),
    search: search.trim(),
    locale: query.locale === undefined || query.locale === "all" ? undefined : parseLocale(query.locale),
  };
}
export type ListQuery = ReturnType<typeof parseListQuery>;
