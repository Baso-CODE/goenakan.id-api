import { ApiError } from "../../../utils/api-error";
import { SOURCE_GROUPS, suspiciousNamespace, type Candidate, type SourceGroup } from "./import-preview-policy";
import { parseContentSearch } from "./media-content-search";

export type MediaCategory = SourceGroup | "all" | "referenced" | "unclassified";
export type MediaIdentity = { publicId: string; url: string };
export const MAX_CLASSIFIED_ASSETS = 10_000;

export function parseCategoryQuery(query: Record<string, unknown>) {
  if (Object.keys(query).some(key => !["category", "page", "limit", "q", "status", "format", "sort", "contentQ", "origin", "dateFrom", "dateTo"].includes(key))) throw new ApiError("Unknown category query field", 400);
  const category = query.category ?? "all";
  if (typeof category !== "string" || (category !== "all" && category !== "referenced" && category !== "unclassified" && !Object.prototype.hasOwnProperty.call(SOURCE_GROUPS, category))) throw new ApiError("Invalid media category", 400);
  const status = query.status ?? "active";
  if (status !== "active" && status !== "archived") throw new ApiError("Invalid media status", 400);
  const q = query.q ?? "";
  if (typeof q !== "string" || q.length > 100 || /[\u0000-\u001f\u007f]/.test(q)) throw new ApiError("Invalid media search", 400);
  const contentQ = parseContentSearch(query.contentQ);
  if (contentQ && category === "unclassified") throw new ApiError("Content search requires a supported source category", 400);
  const integer = (value: unknown, fallback: number, max: number) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value)) throw new ApiError("Invalid media pagination", 400);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new ApiError("Invalid media pagination", 400);
    return n;
  };
  return { category: category as MediaCategory, status, q: q.trim(), contentQ, page: integer(query.page, 1, 10000), limit: integer(query.limit, 24, 60) };
}

// Only exact identities from the existing public allowlist qualify. This is not a
// privacy approval, usage audit, or proof that an unclassified asset is unused.
export function groupsForAsset(asset: MediaIdentity, candidates: ReadonlyMap<string, Candidate>): SourceGroup[] {
  const c = candidates.get(asset.publicId.toLowerCase());
  if (!c || c.conflict || c.publicId !== asset.publicId || c.url !== asset.url || suspiciousNamespace(c.publicId)) return [];
  return (Object.keys(SOURCE_GROUPS) as SourceGroup[]).filter(group => c.groups.includes(group));
}

export function matchesCategory(groups: readonly SourceGroup[], category: MediaCategory) {
  if (category === "all") return true;
  if (category === "referenced") return groups.length > 0;
  if (category === "unclassified") return groups.length === 0;
  return groups.includes(category);
}
