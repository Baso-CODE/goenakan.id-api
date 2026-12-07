import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import { ApiError } from "../../../utils/api-error";
import { newsletterImageSnapshot } from "./newsletter-image";
import type { ContentKind, ListQuery, NewsletterContentInput, NewsletterLocale } from "./campaign-validation";

@injectable()
export class NewsletterCampaignService {
  constructor(private readonly prisma: PrismaService) {}

  async list(kind: ContentKind, query: ListQuery) {
    const { page, take, search, locale } = query;
    const where = {
      ...(locale && { locale }),
      ...(search && { OR: [{ name: { contains: search } }, { subject: { contains: search } }] }),
    };
    const pagination = {
      skip: (page - 1) * take, take,
      orderBy: [{ updatedAt: "desc" as const }, { id: "desc" as const }],
    };
    const [data, total] = kind === "campaign"
      ? await this.prisma.$transaction([
          this.prisma.newsletterCampaign.findMany({ where, ...pagination }),
          this.prisma.newsletterCampaign.count({ where }),
        ])
      : await this.prisma.$transaction([
          this.prisma.newsletterTemplate.findMany({ where, ...pagination }),
          this.prisma.newsletterTemplate.count({ where }),
        ]);
    return { data, meta: { page, perPage: take, total, hasNext: page * take < total, hasPrevious: page > 1 } };
  }

  async create(kind: ContentKind, input: NewsletterContentInput, actorId: string) {
    const { imageMediaAssetId, ...content } = input;
    const image = await newsletterImageSnapshot(this.prisma, imageMediaAssetId);
    const data = { ...content, ...image, createdById: actorId, updatedById: actorId };
    return kind === "campaign"
      ? this.prisma.newsletterCampaign.create({ data: { ...data, status: "DRAFT" } })
      : this.prisma.newsletterTemplate.create({ data });
  }

  async update(kind: ContentKind, id: string, version: number, input: NewsletterContentInput, actorId: string) {
    return this.prisma.$transaction(async tx => {
      const { imageMediaAssetId, ...content } = input;
      const image = await newsletterImageSnapshot(tx, imageMediaAssetId);
      const data = { ...content, ...image, updatedById: actorId, version: { increment: 1 } };
      if (kind === "campaign") {
        const result = await tx.newsletterCampaign.updateMany({ where: { id, version, status: "DRAFT" }, data });
        if (result.count !== 1) throw new ApiError("Campaign changed, no longer exists, or is not a draft. Refresh the page.", 409);
        return tx.newsletterCampaign.findUniqueOrThrow({ where: { id } });
      }
      const result = await tx.newsletterTemplate.updateMany({ where: { id, version }, data });
      if (result.count !== 1) throw new ApiError("Template changed or no longer exists. Refresh the page.", 409);
      return tx.newsletterTemplate.findUniqueOrThrow({ where: { id } });
    });
  }

  async remove(kind: ContentKind, id: string, version: number) {
    const result = kind === "campaign"
      ? await this.prisma.newsletterCampaign.deleteMany({ where: { id, version, status: "DRAFT" } })
      : await this.prisma.newsletterTemplate.deleteMany({ where: { id, version } });
    if (result.count !== 1) throw new ApiError("Record changed, no longer exists, or is not a draft. Refresh the page.", 409);
  }

  async estimateAudience(locale: NewsletterLocale) {
    // Count only; do not expose subscriber emails to campaign users.
    const eligible = await this.prisma.newsletterSubscriber.count({
      where: { locale, status: "SUBSCRIBED", subscribedAt: { not: null }, unsubscribeTokenHash: { not: null } },
    });
    return { locale, eligible, calculatedAt: new Date().toISOString() };
  }
}
