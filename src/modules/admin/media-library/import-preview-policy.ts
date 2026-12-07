import { ApiError } from "../../../utils/api-error";

export const SOURCE_GROUPS = {
  products: ["product", "productVariant", "productImage", "productVariantImage", "productCategory", "productSEO"],
  articles: ["article", "articleSEO"],
  "website-content": ["heroSlide", "popupBanner", "heroBannerProduct"],
  portfolio: ["portfolio", "eventCategory"],
  "success-stories": ["successStory"],
  "brand-logos": ["clientLogo", "brandClient"],
  "other-content": ["bestPriceGuarantee", "policy", "faq"],
} as const;
export type SourceGroup = keyof typeof SOURCE_GROUPS;
export type ImportSource = SourceGroup | "all";
export type Candidate = {
  publicId: string;
  url: string;
  altText: string | null;
  groups: SourceGroup[];
  models: string[];
  references: number;
  conflict: boolean;
};
export type ImportMetadata = {
  assetId: string; publicId: string; url: string; originalName: string;
  format: string; bytes: number; width: number; height: number; altText: string | null;
};
export type PreviewResult = {
  status: "ready" | "existing" | "skipped" | "error";
  groups: SourceGroup[];
  models: string[];
  references: number;
  reason?: string;
  publicId?: string;
  archived?: boolean;
  metadata?: ImportMetadata;
  manualReviewRequired: boolean;
};
export function sourceGroup(model: string): SourceGroup {
  for (const [key, models] of Object.entries(SOURCE_GROUPS)) {
    if ((models as readonly string[]).includes(model)) return key as SourceGroup;
  }
  throw new Error("Unclassified public import source");
}
export function parsePreviewQuery(query: Record<string, unknown>) {
  if (Object.keys(query).some(k => !["source", "page", "limit", "q"].includes(k))) throw new ApiError("Unknown preview query field", 400);
  const source = query.source ?? "all";
  if (typeof source !== "string" || (source !== "all" && !Object.prototype.hasOwnProperty.call(SOURCE_GROUPS, source))) throw new ApiError("Invalid import source", 400);
  const integer = (v: unknown, fallback: number, max: number) => {
    if (v === undefined) return fallback;
    if (typeof v !== "string" || !/^\d+$/.test(v)) throw new ApiError("Invalid preview pagination", 400);
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new ApiError("Invalid preview pagination", 400);
    return n;
  };
  const q = query.q ?? "";
  if (typeof q !== "string" || q.length > 100 || /[\u0000-\u001f\u007f]/.test(q)) throw new ApiError("Invalid preview search", 400);
  return { source: source as ImportSource, page: integer(query.page, 1, 10000), limit: integer(query.limit, 5, 10), q: q.trim().toLowerCase() };
}
export function filterCandidates(candidates: Candidate[], source: ImportSource, q: string) {
  return candidates.filter(c => (source === "all" || c.groups.includes(source)) && (!q || c.publicId.toLowerCase().includes(q) || (c.altText ?? "").toLowerCase().includes(q)));
}
// Conservative extra denylist. It is not an exhaustive privacy classifier.
export function suspiciousNamespace(id: string) {
  return id.toLowerCase().split("/").slice(0, -1).some(s => /(?:^|[-_])(?:quotation|invoice|signature|signatures|avatar|avatars|customer|customers|vendor|vendors|private|internal|color[-_]?mask|purchase[-_]?order|documents?)(?:$|[-_])/.test(s));
}
export function baseResult(c: Candidate): Pick<PreviewResult, "groups" | "models" | "references" | "manualReviewRequired"> {
  return { groups: c.groups, models: c.models, references: c.references, manualReviewRequired: true };
}
