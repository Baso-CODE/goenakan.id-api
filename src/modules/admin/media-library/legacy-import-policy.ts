export const FORMATS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);

export type ParsedMedia = { publicId: string; url: string; format: string };

/** Accept only unsigned, versioned, original image URLs on the configured account.
 * Transformations, foreign hosts, private/authenticated URLs, query strings and
 * unusual IDs are intentionally deferred for manual review. */
export function parseLegacyImage(raw: string, cloudName: string): ParsedMedia | null {
  try {
    const url = new URL(raw);
    if (url.origin !== "https://res.cloudinary.com" || url.username || url.password || url.search || url.hash) return null;
    const parts = url.pathname.split("/").slice(1);
    if (parts[0] !== cloudName || parts[1] !== "image" || parts[2] !== "upload" || !/^v\d+$/.test(parts[3] ?? "")) return null;
    const path = parts.slice(4).map(decodeURIComponent);
    if (!path.length || path.some(p => !/^[a-zA-Z0-9_.-]+$/.test(p) || p === "." || p === "..")) return null;
    const file = path.pop()!;
    const dot = file.lastIndexOf(".");
    if (dot < 1) return null;
    const format = file.slice(dot + 1).toLowerCase();
    const publicId = [...path, file.slice(0, dot)].join("/");
    if (!FORMATS.has(format) || !publicId || publicId.length > 255) return null;
    return { publicId, url: url.href, format };
  } catch { return null; }
}

export function htmlImageSources(html: string): string[] {
  const urls: string[] = [];
  for (const tag of html.matchAll(/<img\b[^>]*>/gi)) {
    const m = tag[0].match(/\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (m) urls.push((m[1] ?? m[2] ?? m[3]).replace(/&amp;/g, "&"));
  }
  return urls;
}

export function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}
