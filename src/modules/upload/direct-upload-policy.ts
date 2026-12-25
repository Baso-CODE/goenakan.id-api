import { randomUUID } from "node:crypto";
import { ApiError } from "../../utils/api-error";
import type { AuthenticatedUser } from "../../middleware/AuthenticatedUser";

const mib = 1024 * 1024;

const RASTER_MIME = [
  "image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif",
  "image/avif", "image/heic", "image/heif",
] as const;
const RASTER_FORMATS = "jpg,jpeg,png,webp,gif,avif,heic,heif";

const PRODUCT_ATTRIBUTE_PERMISSIONS = [
  "create_product", "update_product", "create_product_attribute", "update_product_attribute",
] as const;
const PRODUCT_VIDEO_PERMISSIONS = ["create_product", "update_product"] as const;

const POLICIES = {
  "product-model-image": {
    folder: "goenakan/products/model-images", resourceType: "image",
    formats: RASTER_FORMATS, mimeTypes: RASTER_MIME, maxBytes: 10 * mib,
    permissions: PRODUCT_ATTRIBUTE_PERMISSIONS, superAdminOnly: false,
  },
  "product-color-mask": {
    folder: "goenakan/products/color-masks", resourceType: "image",
    formats: "png", mimeTypes: ["image/png"], maxBytes: 10 * mib,
    permissions: PRODUCT_ATTRIBUTE_PERMISSIONS, superAdminOnly: false,
  },
  "product-video": {
    folder: "goenakan/products/videos", resourceType: "video",
    formats: "mp4,mov,webm", mimeTypes: ["video/mp4", "video/quicktime", "video/webm"],
    maxBytes: 30 * mib, permissions: PRODUCT_VIDEO_PERMISSIONS, superAdminOnly: false,
  },
  "supplier-cogs-image": {
    folder: "goenakan/supplier-cogs/images", resourceType: "image",
    formats: RASTER_FORMATS, mimeTypes: RASTER_MIME, maxBytes: 10 * mib,
    permissions: [], superAdminOnly: true,
  },
} as const;

export type DirectUploadPurpose = keyof typeof POLICIES;
export type DirectUploadParams = {
  timestamp: number;
  folder: string;
  public_id: string;
  allowed_formats: string;
  overwrite: "false";
  type: "upload";
};

// All request data is untrusted metadata, not the actual bytes uploaded to Cloudinary.
export function authorizeDirectUpload(raw: unknown, user: AuthenticatedUser | undefined) {
  if (!user) throw new ApiError("Unauthorized", 401);
  if (user.role === "CUSTOMER") throw new ApiError("Forbidden", 403);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError("Invalid upload request", 400);
  }
  const input = raw as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== 3 || !keys.every((key) => ["purpose", "mimeType", "size"].includes(key))) {
    throw new ApiError("Invalid upload request fields", 400);
  }
  const { purpose, mimeType, size } = input;
  if (typeof purpose !== "string" || !Object.prototype.hasOwnProperty.call(POLICIES, purpose)) {
    throw new ApiError("Upload purpose not allowed", 400);
  }
  const policy = POLICIES[purpose as DirectUploadPurpose];
  const required: readonly string[] = policy.permissions;
  if (user.role !== "SUPER_ADMIN" &&
      (policy.superAdminOnly || !required.some((permission) => user.permissions?.includes(permission)))) {
    throw new ApiError("Forbidden: upload permission required", 403);
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) {
    throw new ApiError("Invalid file size", 400);
  }
  if (size > policy.maxBytes) throw new ApiError("File exceeds allowed size", 413);
  const mimeTypes: readonly string[] = policy.mimeTypes;
  if (typeof mimeType !== "string" || !mimeTypes.includes(mimeType)) {
    throw new ApiError("File type not allowed", 400);
  }
  return policy;
}

export function prepareDirectUpload(raw: unknown, user: AuthenticatedUser | undefined) {
  const policy = authorizeDirectUpload(raw, user);
  const params: DirectUploadParams = {
    timestamp: Math.floor(Date.now() / 1000),
    folder: policy.folder,
    public_id: randomUUID(),
    allowed_formats: policy.formats,
    overwrite: "false",
    type: "upload",
  };
  return { params, resourceType: policy.resourceType };
}
