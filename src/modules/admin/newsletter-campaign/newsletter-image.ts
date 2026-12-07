import { ApiError } from "../../../utils/api-error";
import type { PrismaService } from "../../prisma/prisma.service";

export type NewsletterImageSelection = string | null | undefined;
export function parseNewsletterImageId(raw: unknown): NewsletterImageSelection {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(raw)) {
    throw new ApiError("Invalid newsletter media asset ID.", 400);
  }
  return raw;
}

// The current library only accepts public Cloudinary image assets.
// Reject arbitrary external URLs; never fetch remote content server-side.
export function isNewsletterImageUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return raw.length <= 2048 && !/\s/.test(raw) && url.origin === "https://res.cloudinary.com" &&
      !url.username && !url.password && !url.search && !url.hash &&
      /^\/[^/]+\/image\/upload\/.+$/i.test(url.pathname);
  } catch { return false; }
}

type ImageStore = Pick<PrismaService, "mediaAsset">;
export async function newsletterImageSnapshot(prisma: ImageStore, raw: unknown) {
  const id = parseNewsletterImageId(raw);
  if (id === undefined) return {}; // old clients and unchanged edit preserve snapshot
  if (id === null) return { imageMediaAssetId: null, imageUrl: null, imageAltText: null };
  const asset = await prisma.mediaAsset.findFirst({
    where: { id, archivedAt: null }, select: { id: true, url: true, altText: true },
  });
  if (!asset) throw new ApiError("Active Media Library image not found.", 404);
  if (!isNewsletterImageUrl(asset.url)) throw new ApiError("Unsupported newsletter image URL.", 400);
  return { imageMediaAssetId: asset.id, imageUrl: asset.url, imageAltText: asset.altText ?? "" };
}
