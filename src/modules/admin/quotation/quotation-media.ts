import type { Request, Response, NextFunction } from "express";
import type { PrismaService } from "../../prisma/prisma.service";
import { ApiError } from "../../../utils/api-error";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";
import { resolveMediaSelection } from "../media-library/media-selection";

export type QuotationImageItem = { id?: string; imageMediaAssetId?: unknown; imageUploadExpected?: boolean };
export type QuotationImageSnapshot = { url: string; publicId: string };

export function requireQuotationMediaRead(req: Request, res: Response, next: NextFunction): void {
  if (Array.isArray(req.body?.items) && req.body.items.some((item: QuotationImageItem) => item?.imageMediaAssetId !== undefined)) {
    autoVerifyPermission("media_asset", "read")(req, res, next);
    return;
  }
  next();
}

// Validate the entire request before uploading any file or modifying the quotation.
export async function prepareQuotationImages(
  prisma: PrismaService,
  items: QuotationImageItem[] | undefined,
  files: Express.Multer.File[] = [],
  previousIds?: ReadonlySet<string>,
) {
  if (items !== undefined && (!Array.isArray(items) || items.length === 0)) {
    throw new ApiError("Quotation harus memiliki minimal satu item.", 400);
  }
  const rows = items ?? [];
  const fileByItemIndex: Record<number, Express.Multer.File> = {};
  const snapshots: Record<number, QuotationImageSnapshot> = {};
  const seenIds = new Set<string>();
  for (const file of files) {
    const match = file.fieldname.match(/^items\[(0|[1-9]\d*)\]\[image\]$/);
    const index = match ? Number(match[1]) : -1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= rows.length) {
      throw new ApiError("Field upload gambar quotation tidak valid.", 400);
    }
    if (fileByItemIndex[index]) throw new ApiError(`Duplicate upload untuk item ke-${index + 1}.`, 400);
    if (!file.mimetype?.startsWith("image/") || file.size <= 0 || file.size > 5 * 1024 * 1024) {
      throw new ApiError(`Gambar item ke-${index + 1} harus berupa gambar maksimal 5MB.`, 400);
    }
    fileByItemIndex[index] = file;
  }
  for (const [index, item] of rows.entries()) {
    if (!item || typeof item !== "object") throw new ApiError("Invalid quotation item.", 400);
    if (previousIds && item.id !== undefined) {
      if (typeof item.id !== "string" || !previousIds.has(item.id) || seenIds.has(item.id)) {
        throw new ApiError("Invalid or duplicate quotation item ID.", 400);
      }
      seenIds.add(item.id);
    }
    const file = fileByItemIndex[index];
    if (item.imageUploadExpected && !file) {
      throw new ApiError(`Gambar item ke-${index + 1} tidak diterima server.`, 400);
    }
    const asset = await resolveMediaSelection(prisma, item.imageMediaAssetId, file, `quotation item ${index + 1}`);
    if (asset) snapshots[index] = { url: asset.url, publicId: asset.publicId };
  }
  return { fileByItemIndex, snapshots };
}
