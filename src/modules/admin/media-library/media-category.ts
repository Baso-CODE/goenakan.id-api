import type { Prisma } from "@prisma/client";
import type { PrismaService } from "../../prisma/prisma.service";
import { ApiError } from "../../../utils/api-error";
import { collectImportCandidates, withImportScan } from "./import-preview";
import { groupsForAsset, matchesCategory, MAX_CLASSIFIED_ASSETS, parseCategoryQuery } from "./media-category-policy";
import { mediaListOptions } from "./media-list-options";
import { MAX_CONTENT_CANDIDATES } from "./media-content-search";
import { suspiciousNamespace } from "./import-preview-policy";

// Separate from the normal list: no Cloudinary network call, usage/private scan,
// filesystem changes, or write operations. The existing picker is unaffected.
export async function listClassifiedMedia(prisma: PrismaService, query: Record<string, unknown>) {
  const input = parseCategoryQuery(query);
  const options = mediaListOptions(query);
  return withImportScan(async deadline => {
    try {
      const check = () => { if (Date.now() >= deadline) throw new ApiError("Category scan time budget exceeded; use the standard Media Library view", 503); };
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
      if (!cloudName) throw new ApiError("Cloudinary configuration unavailable", 503);
      const where: Prisma.MediaAssetWhereInput = {
        archivedAt: input.status === "archived" ? { not: null } : null,
        ...options.where,
      };
      // A title lookup starts from matching editorial records rather than scanning
      // every asset. This also works when the whole library exceeds 10,000 assets.
      const content = input.contentQ ? await collectImportCandidates(prisma, cloudName, deadline, {
        q: input.contentQ, group: input.category === "unclassified" || input.category === "referenced" ? "all" : input.category,
      }) : null;
      const contentIds = content?.candidates.filter(c => !c.conflict && !suspiciousNamespace(c.publicId)).map(c => c.publicId);
      if (contentIds && contentIds.length > MAX_CONTENT_CANDIDATES) throw new ApiError("Too many matching images; narrow the content title or choose a source", 400);
      const scopedWhere: Prisma.MediaAssetWhereInput = contentIds ? { AND: [where, { publicId: { in: contentIds } }] } : where;
      // Read only IDs/identity first, not every asset's full metadata. Bound memory
      // and reject an oversized query instead of returning silently truncated totals.
      check();
      const identities = contentIds?.length === 0 ? [] : await prisma.mediaAsset.findMany({ where: scopedWhere, select: { id: true, publicId: true, url: true }, orderBy: options.orderBy, take: MAX_CLASSIFIED_ASSETS + 1 });
      if (identities.length > MAX_CLASSIFIED_ASSETS) throw new ApiError("Category view limit exceeded; narrow your search or use the standard Media Library view", 503);
      check();
      const collected = content ?? (identities.length ? await collectImportCandidates(prisma, cloudName, deadline) : { candidates: [], scannedRows: 0, unsupportedReferences: 0 });
      const byId = new Map(collected.candidates.map(c => [c.publicId.toLowerCase(), c]));
      const classified = identities.map(asset => ({ asset, groups: groupsForAsset(asset, byId) }));
      const filtered = classified.filter(row => (!content || row.groups.length > 0) && matchesCategory(row.groups, input.category));
      const offset = (input.page - 1) * input.limit;
      const page = filtered.slice(offset, offset + input.limit);
      check();
      const assets = page.length ? await prisma.mediaAsset.findMany({ where: { AND: [scopedWhere, { id: { in: page.map(row => row.asset.id) } }] } }) : [];
      const current = new Map(assets.map(a => [a.id, a]));
      const data = page.map(row => {
        const asset = current.get(row.asset.id);
        if (!asset || asset.publicId !== row.asset.publicId || asset.url !== row.asset.url) throw new ApiError("Media changed during category scan; refresh and try again", 409);
        return { ...asset, groups: row.groups };
      });
      check();
      return { data, meta: { category: input.category, contentQ: input.contentQ, page: input.page, limit: input.limit, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / input.limit)), scannedRows: collected.scannedRows, unsupportedReferences: collected.unsupportedReferences, scannedAt: new Date().toISOString(), dbWrites: 0, cloudinaryWrites: 0 } };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("Media category scan unavailable; use the standard Media Library view or retry", 503);
    }
  });
}
