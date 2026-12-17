import type { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";

export function mediaListOptions(query: { q?: unknown; format?: unknown; sort?: unknown }) {
  if (query.q !== undefined && (typeof query.q !== "string" || query.q.length > 100 || /[\u0000-\u001f\u007f]/.test(query.q))) throw new ApiError("Invalid media search", 400);
  const q = typeof query.q === "string" ? query.q.trim() : "";
  const format = query.format ?? "all";
  if (format !== "all" && format !== "jpg" && format !== "png" && format !== "webp") throw new ApiError("Invalid media format", 400);
  const sort = query.sort ?? "newest";
  const sorts: Record<string, Prisma.MediaAssetOrderByWithRelationInput[]> = {
    newest: [{ createdAt: "desc" }, { id: "desc" }], oldest: [{ createdAt: "asc" }, { id: "asc" }],
    name: [{ originalName: "asc" }, { id: "asc" }], largest: [{ bytes: "desc" }, { id: "asc" }], smallest: [{ bytes: "asc" }, { id: "asc" }],
  };
  if (typeof sort !== "string" || !Object.prototype.hasOwnProperty.call(sorts, sort)) throw new ApiError("Invalid media sorting", 400);
  const where: Prisma.MediaAssetWhereInput = {
    ...(q ? { OR: [{ originalName: { contains: q } }, { altText: { contains: q } }, { publicId: { contains: q } }, { url: { contains: q } }] } : {}),
    ...(format !== "all" ? { format: format === "jpg" ? { in: ["jpg", "jpeg"] } : format } : {}),
  };
  return { where, orderBy: sorts[sort] };
}
