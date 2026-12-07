import type { NextFunction, Request, Response } from "express";
import { autoVerifyPermission } from "../../../../middleware/permission.middleware";
import { ApiError } from "../../../../utils/api-error";
import type { PrismaService } from "../../../prisma/prisma.service";
import { resolveMediaSelection } from "../../media-library/media-selection";
import type { CreateProductDTO, CreateProductImageDTO } from "./dto/createProduct.dto";
import type { UpdateProductVariantsDTO, UpdateProductVariantFiles } from "./dto/updateVariantsProduct.dto";

type Asset = NonNullable<Awaited<ReturnType<typeof resolveMediaSelection>>>;
type VariantEntry = NonNullable<CreateProductDTO["variantImageEntries"]>[number];
type UpdateImage = UpdateProductVariantsDTO["variants"][number]["images"][number];
type GalleryEntry = { meta: CreateProductImageDTO; asset?: Asset; file?: Express.Multer.File };
type PreparedVariant = { meta: VariantEntry; asset?: Asset; file?: Express.Multer.File };
const has = (obj: unknown, key: string) => !!obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export function combinationKey(ids: readonly string[]): string { return JSON.stringify([...ids].sort()); }

export function requireProductMediaRead(mode: "create" | "update") {
  const verify = autoVerifyPermission("media_asset", "read");
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const body = mode === "update" ? JSON.parse(req.body.data) : req.body;
      const entries = mode === "create"
        ? [...list(body?.imagesMetadata), ...list(body?.variantImageEntries)]
        : list(body?.variants).flatMap((v) => list((v as { images?: unknown } | null)?.images));
      if (entries.some((entry) => has(entry, "mediaAssetId"))) { verify(req, res, next); return; }
      next();
    } catch (error) { next(error instanceof ApiError ? error : new ApiError("Invalid product media payload", 400)); }
  };
}

function checkIndex(index: unknown, files: Express.Multer.File[], used: Set<number>): Express.Multer.File {
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= files.length || used.has(index)) {
    throw new ApiError("Invalid or duplicate media file index", 400);
  }
  used.add(index);
  return files[index];
}
function checkMeta(meta: unknown): asserts meta is Record<string, unknown> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new ApiError("Invalid media metadata", 400);
}

export async function prepareCreateMedia(prisma: PrismaService, data: CreateProductDTO, files: { images?: Express.Multer.File[]; variantImages?: { [index: number]: Express.Multer.File[] } }) {
  let gallery: GalleryEntry[] | undefined;
  let variants: PreparedVariant[] | undefined;
  if (data.imagesMetadata !== undefined && !Array.isArray(data.imagesMetadata)) throw new ApiError("Invalid gallery metadata", 400);
  const metadata = data.imagesMetadata || [];
  if (metadata.some((m) => has(m, "mediaAssetId"))) {
    const localFiles = files.images || [];
    gallery = [];
    let fileIndex = 0;
    for (const meta of metadata) {
      checkMeta(meta);
      if (has(meta, "mediaAssetId")) {
        if (meta.url !== undefined || meta.publicId !== undefined) throw new ApiError("Choose either URL/public ID or Media Library", 400);
        const asset = await resolveMediaSelection(prisma, meta.mediaAssetId, undefined, "product gallery");
        if (!asset) throw new ApiError("Missing media asset ID", 400);
        gallery.push({ meta, asset });
      } else if (meta.url) {
        gallery.push({ meta }); // legacy size-default mockup URLs
      } else {
        const file = localFiles[fileIndex++];
        if (!file) throw new ApiError("Missing local gallery file", 400);
        gallery.push({ meta, file });
      }
    }
    if (fileIndex !== localFiles.length) throw new ApiError("Unexpected local gallery file", 400);
    if (gallery.filter((entry) => entry.meta.isFeatured === true).length > 1) throw new ApiError("Only one featured gallery image is allowed", 400);
  }
  if (data.variantImageEntries !== undefined) {
    if (!Array.isArray(data.variantImageEntries)) throw new ApiError("Invalid variant image entries", 400);
    const raw = files.variantImages as unknown;
    if (raw !== undefined && !Array.isArray(raw)) throw new ApiError("Expected flat variant image files", 400);
    const flatFiles = (raw || []) as Express.Multer.File[];
    const used = new Set<number>();
    const featured = new Set<string>();
    variants = [];
    if (data.variantImageEntries.length > 0 && !data.isCustom) throw new ApiError("Variant images require a custom product", 400);
    for (const meta of data.variantImageEntries) {
      checkMeta(meta);
      if (!Number.isInteger(meta.variantIndex) || meta.variantIndex < 0 || !Array.isArray(meta.attributeValueIds) || !meta.attributeValueIds.length || meta.attributeValueIds.some((id) => typeof id !== "string" || !id) || new Set(meta.attributeValueIds).size !== meta.attributeValueIds.length) {
        throw new ApiError("Invalid variant combination for media", 400);
      }
      const key = combinationKey(meta.attributeValueIds);
      if (meta.isFeatured === true) {
        if (featured.has(key)) throw new ApiError("Only one featured image per variant is allowed", 400);
        featured.add(key);
      }
      if (has(meta, "mediaAssetId")) {
        if (meta.fileIndex !== undefined || has(meta, "url") || has(meta, "publicId")) throw new ApiError("Choose either upload or Media Library for variant", 400);
        const asset = await resolveMediaSelection(prisma, meta.mediaAssetId, undefined, "variant image");
        if (!asset) throw new ApiError("Missing media asset ID", 400);
        variants.push({ meta, asset });
      } else variants.push({ meta, file: checkIndex(meta.fileIndex, flatFiles, used) });
    }
    if (used.size !== flatFiles.length) throw new ApiError("Unexpected variant image files", 400);
  }
  return { gallery, variants };
}

// Preflight ownership, indices and selected asset IDs before the existing update service mutates data.
export async function prepareVariantUpdateMedia(prisma: PrismaService, dto: UpdateProductVariantsDTO, files: UpdateProductVariantFiles): Promise<Map<UpdateImage, Asset>> {
  if (!Array.isArray(dto.variants)) throw new ApiError("Invalid variants payload", 400);
  const existing = await prisma.productVariant.findMany({ where: { productId: dto.productId }, select: { id: true, images: { select: { id: true } } } });
  const allowed = new Map(existing.map((v) => [v.id, new Set(v.images.map((i) => i.id))]));
  const seenVariants = new Set<string>();
  const usedFiles = new Set<number>();
  const result = new Map<UpdateImage, Asset>();
  for (const variant of dto.variants) {
    checkMeta(variant);
    if (variant.variantId !== undefined) {
      if (!allowed.has(variant.variantId) || seenVariants.has(variant.variantId)) throw new ApiError("Variant does not belong to product or is duplicated", 400);
      seenVariants.add(variant.variantId);
    }
    if (variant._isDeleted) continue;
    if (!Array.isArray(variant.images)) throw new ApiError("Invalid variant images", 400);
    const seenImages = new Set<string>();
    for (const image of variant.images) {
      checkMeta(image);
      if (image.id != null) {
        if (!variant.variantId || !allowed.get(variant.variantId)?.has(image.id) || seenImages.has(image.id)) throw new ApiError("Image does not belong to variant or is duplicated", 400);
        seenImages.add(image.id);
      }
      if (image._isDeleted) continue;
      if (has(image, "mediaAssetId")) {
        if (image.id != null || image.fileIndex != null || has(image, "url") || has(image, "publicId")) throw new ApiError("Choose either existing image, upload or Media Library", 400);
        const asset = await resolveMediaSelection(prisma, image.mediaAssetId, undefined, "variant image");
        if (!asset) throw new ApiError("Missing media asset ID", 400);
        result.set(image, asset);
      } else if (image.fileIndex != null) {
        if (image.id != null) throw new ApiError("Add replacement image as a new row", 400);
        checkIndex(image.fileIndex, files?.variantImages || [], usedFiles);
      } else if (image.id == null) throw new ApiError("Missing variant image source", 400);
    }
  }
  if (usedFiles.size !== (files?.variantImages || []).length) throw new ApiError("Unexpected variant image files", 400);
  return result;
}
