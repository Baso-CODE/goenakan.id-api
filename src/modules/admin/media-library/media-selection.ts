import { NextFunction, Request, Response } from "express";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";
import { ApiError } from "../../../utils/api-error";
import { PrismaService } from "../../prisma/prisma.service";

// Attach after Multer and after the owning module's permission middleware.
export function requireMediaReadWhenSelected(...fields: string[]) {
  const verify = autoVerifyPermission("media_asset", "read");
  return (req: Request, res: Response, next: NextFunction): void => {
    if (fields.some((field) => req.body?.[field] !== undefined)) {
      verify(req, res, next);
      return;
    }
    next();
  };
}

// Never trust a URL or Cloudinary public ID supplied by the picker client.
// An omitted field preserves the original upload/edit path.
export async function resolveMediaSelection(
  prisma: PrismaService,
  assetId: unknown,
  file: Express.Multer.File | undefined,
  field: string,
): Promise<{ id: string; url: string; publicId: string } | undefined> {
  if (assetId === undefined) return undefined;
  if (typeof assetId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(assetId)) {
    throw new ApiError(`Invalid ${field} media asset ID`, 400);
  }
  if (file) throw new ApiError(`Choose either upload or Media Library for ${field}`, 400);
  const asset = await prisma.mediaAsset.findFirst({
    where: { id: assetId, archivedAt: null },
    select: { id: true, url: true, publicId: true },
  });
  if (!asset) throw new ApiError(`Active Media Library image not found for ${field}`, 404);
  return asset;
}
