import { Prisma } from "@prisma/client";
import type { PrismaService } from "../../prisma/prisma.service";

// Only editorial records are exposed; operational/private models remain count-only.
// SQL fragments and admin routes below are fixed, never supplied by the client.
const EDITORIAL: Record<string, { title: string; route: string; position: string; join?: string; id?: string }> = {
  Product: { title: "src.name_id", route: "/super-admin/products/update/", position: "Product description" },
  ProductImage: { title: "p.name_id", id: "p.id", join: "JOIN products p ON p.id = src.productId", route: "/super-admin/products/update/", position: "Product image / color mask" },
  ProductVariant: { title: "p.name_id", id: "p.id", join: "JOIN products p ON p.id = src.productId", route: "/super-admin/products/update/", position: "Variant description" },
  ProductVariantImage: { title: "p.name_id", id: "p.id", join: "JOIN product_variants v ON v.id = src.variantId JOIN products p ON p.id = v.productId", route: "/super-admin/products/update/", position: "Variant gallery" },
  ProductSEO: { title: "p.name_id", id: "p.id", join: "JOIN products p ON p.id = src.productId", route: "/super-admin/products/update/", position: "Product SEO image" },
  ProductCategory: { title: "src.name", route: "/super-admin/product-categories/edit/", position: "Product category image / description" },
  Article: { title: "src.title_id", route: "/admin-article/article/edit/", position: "Article cover / content" },
  ArticleSEO: { title: "a.title_id", id: "a.id", join: "JOIN articles a ON a.id = src.articleId", route: "/admin-article/article/edit/", position: "Article SEO image" },
  HeroSlide: { title: "src.title", route: "/super-admin/content/heros/edit/", position: "Hero image" },
  PopupBanner: { title: "src.title", route: "/super-admin/content/banner-popup/edit/", position: "Pop-up banner" },
  HeroBannerProduct: { title: "src.title", route: "/super-admin/content/banner-products/edit/", position: "Product banner" },
  BrandClient: { title: "src.name", route: "/super-admin/content/client-logo/edit/", position: "Client logo" },
  ArticleCategory: { title: "src.name", route: "/admin-article/categories/edit/", position: "Article category description" },
  Portfolio: { title: "src.title_id", route: "/super-admin/content/portfolios/edit/", position: "Portfolio image / description" },
  EventCategory: { title: "src.title_id", route: "/super-admin/content/event-categories/edit/", position: "Event category image" },
  SuccessStory: { title: "src.titleId", route: "/super-admin/content/sucess-stories/edit/", position: "Success story media / content" },
  Policy: { title: "src.titleId", route: "/super-admin/content/policies/edit/", position: "Policy content" },
  BestPriceGuarantee: { title: "src.titleId", route: "/super-admin/content/best-price-guarantee/edit/", position: "Guarantee content" },
  Faq: { title: "src.questionId", route: "/super-admin/content/faqs/items/edit/", position: "FAQ answer" },
};

export type UsageRecord = { id: string; name: string; route: string; position: string };
export const USAGE_DETAIL_LIMIT = 10;
export async function editorialUsageRecords(prisma: PrismaService, model: string, table: Prisma.Sql, predicates: Prisma.Sql[]): Promise<UsageRecord[] | undefined> {
  const config = EDITORIAL[model];
  if (!config) return undefined;
  const rows = await prisma.$queryRaw<{ id: string | number; name: string | null }[]>(Prisma.sql`
    SELECT DISTINCT ${Prisma.raw(config.id ?? "src.id")} AS id, ${Prisma.raw(config.title)} AS name
    FROM (SELECT * FROM ${table} WHERE ${Prisma.join(predicates, " OR ")} LIMIT ${USAGE_DETAIL_LIMIT}) src
    ${Prisma.raw(config.join ?? "")}
  `);
  return rows.map(row => ({ id: String(row.id), name: row.name || "Untitled", route: config.route + encodeURIComponent(String(row.id)), position: config.position }));
}
