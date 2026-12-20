import type { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";

const DAY_MS = 24 * 60 * 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

// Interpret a calendar date in Jakarta (UTC+7), independently of server TZ.
// Use an exclusive upper bound to include every instant of the selected end day.
export function libraryDateRange(from: unknown, to: unknown) {
  const parse = (value: unknown): Date | undefined => {
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApiError("Invalid library registration date; use YYYY-MM-DD", 400);
    const year = Number(value.slice(0, 4));
    const utc = new Date(`${value}T00:00:00.000Z`);
    if (year < 1900 || year > 9998 || !Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) throw new ApiError("Invalid library registration date", 400);
    return new Date(utc.getTime() - WIB_OFFSET_MS);
  };
  const start = parse(from), end = parse(to);
  if (start && end && start.getTime() > end.getTime()) throw new ApiError("Start date must not be after end date", 400);
  return start || end ? { ...(start ? { gte: start } : {}), ...(end ? { lt: new Date(end.getTime() + DAY_MS) } : {}) } : undefined;
}

export type MediaListFilters = { q?: unknown; format?: unknown; sort?: unknown; origin?: unknown; dateFrom?: unknown; dateTo?: unknown };

export function mediaListOptions(query: MediaListFilters) {
  if (query.q !== undefined && (typeof query.q !== "string" || query.q.length > 100 || /[\u0000-\u001f\u007f]/.test(query.q))) throw new ApiError("Invalid media search", 400);
  const q = typeof query.q === "string" ? query.q.trim() : "";
  const format = query.format ?? "all";
  if (format !== "all" && format !== "jpg" && format !== "png" && format !== "webp" && format !== "avif") throw new ApiError("Invalid media format", 400);
  const origin = query.origin ?? "all";
  if (origin !== "all" && origin !== "upload" && origin !== "imported") throw new ApiError("Invalid media origin", 400);
  const createdAt = libraryDateRange(query.dateFrom, query.dateTo);
  const sort = query.sort ?? "newest";
  const sorts: Record<string, Prisma.MediaAssetOrderByWithRelationInput[]> = {
    newest: [{ createdAt: "desc" }, { id: "desc" }], oldest: [{ createdAt: "asc" }, { id: "asc" }],
    name: [{ originalName: "asc" }, { id: "asc" }], largest: [{ bytes: "desc" }, { id: "asc" }], smallest: [{ bytes: "asc" }, { id: "asc" }],
  };
  if (typeof sort !== "string" || !Object.prototype.hasOwnProperty.call(sorts, sort)) throw new ApiError("Invalid media sorting", 400);
  const where: Prisma.MediaAssetWhereInput = {
    ...(q ? { OR: [{ originalName: { contains: q } }, { altText: { contains: q } }, { publicId: { contains: q } }, { url: { contains: q } }] } : {}),
    ...(format !== "all" ? { format: format === "jpg" ? { in: ["jpg", "jpeg"] } : format } : {}),
    ...(origin !== "all" ? { origin: origin === "upload" ? "UPLOAD" : "LEGACY_IMPORT" } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
  return { where, orderBy: sorts[sort] };
}
