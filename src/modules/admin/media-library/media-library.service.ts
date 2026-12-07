import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { fromBuffer } from "file-type";
import sharp from "sharp";
import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { CloudinaryService } from "../../cloudinary/cloudinary.service";
import { PrismaService } from "../../prisma/prisma.service";
import { inspectMediaUsage } from "./media-usage";
import { previewExistingMedia } from "./import-preview";
import { issueSelection } from "./import-selection";
import { importSelectedMedia } from "./import-selected";
import { listClassifiedMedia } from "./media-category";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function positiveInteger(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new ApiError("Invalid pagination parameter", 400);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new ApiError("Invalid pagination parameter", 400);
  }
  return number;
}

@injectable()
export class MediaLibraryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  async importPreview(query: Record<string, unknown>, userId: string) {
    const preview = await previewExistingMedia(this.prisma, query);
    return { ...preview, data: preview.data.map(item => item.status === "ready" && item.metadata ? { ...item, selectionToken: issueSelection(userId, item.metadata) } : item) };
  }

  async importSelected(body: unknown, userId: string) {
    return importSelectedMedia(this.prisma, body, userId);
  }

  async classified(query: Record<string, unknown>) {
    return listClassifiedMedia(this.prisma, query);
  }

  async usage(id: string) {
    return inspectMediaUsage(this.prisma, id);
  }

  async list(query: { page?: unknown; limit?: unknown; q?: unknown; status?: unknown }) {
    const page = positiveInteger(query.page, 1, 10000);
    const limit = positiveInteger(query.limit, 24, 60);
    if (query.q !== undefined && (typeof query.q !== "string" || query.q.length > 100)) {
      throw new ApiError("Invalid search query", 400);
    }
    const q = typeof query.q === "string" ? query.q.trim() : "";
    const status = query.status ?? "active";
    if (status !== "active" && status !== "archived") {
      throw new ApiError("Invalid media status", 400);
    }
    const where: Prisma.MediaAssetWhereInput = {
      archivedAt: status === "archived" ? { not: null } : null,
      ...(q ? { OR: [{ originalName: { contains: q } }, { altText: { contains: q } }] } : {}),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.mediaAsset.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.prisma.mediaAsset.count({ where }),
    ]);
    return { data, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async upload(file: Express.Multer.File | undefined, uploadedById: string) {
    if (!file || !file.buffer.length) throw new ApiError("Image is required", 400);
    if (file.size > MAX_BYTES) throw new ApiError("Maximum image size is 10 MB", 413);
    const detected = await fromBuffer(file.buffer);
    if (!detected || !ALLOWED_TYPES.has(detected.mime)) {
      throw new ApiError("Only JPG, PNG and WebP images are allowed", 415);
    }
    try {
      const metadata = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS }).metadata();
      if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS || (metadata.pages ?? 1) > 1) {
        throw new Error("Invalid image dimensions or animation");
      }
    } catch {
      throw new ApiError("Invalid image, animation, or image exceeds 40 megapixels", 400);
    }
    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const existing = await this.prisma.mediaAsset.findUnique({ where: { sha256 } });
    if (existing) {
      if (existing.archivedAt) throw new ApiError("Image is archived. Restore it from Media Library first.", 409);
      return { asset: existing, reused: true };
    }
    const originalName = (file.originalname.split(/[\\/]/).pop() || "image")
      .replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255) || "image";
    // Preserve original resolution for reuse. Storage IDs are server-generated.
    const uploaded = await this.cloudinary.upload({ ...file, mimetype: detected.mime }, {
      folder: "media-library", public_id: randomUUID(), resource_type: "image",
      overwrite: false, optimize: false,
    });
    try {
      const asset = await this.prisma.mediaAsset.create({ data: {
        publicId: uploaded.public_id, url: uploaded.secure_url, originalName,
        format: uploaded.format, bytes: uploaded.bytes, width: uploaded.width,
        height: uploaded.height, sha256, uploadedById,
      } });
      return { asset, reused: false };
    } catch (error) {
      // Delete only our losing upload after a confirmed duplicate in the database.
      // Never delete on an ambiguous DB failure: the write may have succeeded.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const winner = await this.prisma.mediaAsset.findUnique({ where: { sha256 } });
        if (winner) {
          if (winner.publicId !== uploaded.public_id) {
            try { await this.cloudinary.delete(uploaded.public_id); }
            catch { console.warn("[MEDIA] Duplicate upload cleanup failed", uploaded.public_id); }
          }
          if (winner.archivedAt) throw new ApiError("Image is archived. Restore it first.", 409);
          return { asset: winner, reused: true };
        }
      }
      console.error("[MEDIA] Upload metadata persistence failed; reconcile asset", uploaded.public_id);
      throw error;
    }
  }

  async update(id: string, body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("Invalid request body", 400);
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some((key) => key !== "altText" && key !== "archived")) throw new ApiError("Invalid media field", 400);
    const data: Prisma.MediaAssetUpdateInput = {};
    if (Object.prototype.hasOwnProperty.call(input, "altText")) {
      if (input.altText !== null && (typeof input.altText !== "string" || input.altText.length > 255)) {
        throw new ApiError("Alt text must be at most 255 characters", 400);
      }
      data.altText = typeof input.altText === "string" ? input.altText.trim() || null : null;
    }
    if (Object.prototype.hasOwnProperty.call(input, "archived")) {
      if (typeof input.archived !== "boolean") throw new ApiError("Archived must be a boolean", 400);
      data.archivedAt = input.archived ? new Date() : null;
    }
    if (!Object.keys(data).length) throw new ApiError("No changes supplied", 400);
    return this.prisma.mediaAsset.update({ where: { id }, data });
  }
}
