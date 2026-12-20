import { ApiError } from "../../../utils/api-error";
import type { SourceGroup } from "./import-preview-policy";

export type ContentSearchScope = { q: string; group: SourceGroup | "all" };
export const MAX_CONTENT_CANDIDATES = 1_000;

export function parseContentSearch(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) throw new ApiError("Invalid content search", 400);
  const q = value.trim();
  if (q && q.length < 2) throw new ApiError("Enter at least 2 characters of a content title or SKU", 400);
  return q;
}

// Names use Prisma fields, not mapped SQL columns. The database's existing
// collation controls case/accent matching; escape SQL LIKE metacharacters.
export function contentSourceFilter(model: string, query: string): object {
  const q = query.replace(/[\\%_]/g, ch => "\\" + ch);
  const fields = (...names: string[]) => ({ OR: names.map(name => ({ [name]: { contains: q } })) });
  const product = fields("name", "name_en", "sku", "slug");
  const variant = { OR: [fields("variantName", "sku"), { product }] };
  const article = fields("title_id", "title_en", "slug");
  switch (model) {
    case "product": return product;
    case "productVariant": return variant;
    case "productImage": case "productSEO": return { product };
    case "productVariantImage": return { variant };
    case "productCategory": return fields("name_id", "name_en", "slug");
    case "article": return article;
    case "articleSEO": return { article };
    case "heroSlide": case "policy": case "bestPriceGuarantee": return fields("titleId", "titleEn");
    case "popupBanner": return fields("title");
    case "heroBannerProduct": return fields("title", "subtitle");
    case "clientLogo": return fields("name");
    case "brandClient": return fields("name", "slug");
    case "portfolio": return fields("title_id", "title_en", "slug", "clientName");
    case "eventCategory": return fields("title_id", "title_en", "slug");
    case "successStory": return fields("titleId", "titleEn", "slug");
    case "faq": return fields("questionId", "questionEn");
    default: throw new Error("Content search source is not configured");
  }
}
