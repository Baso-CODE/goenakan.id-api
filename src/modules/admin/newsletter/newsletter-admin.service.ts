import { Prisma, type NewsletterSubscriberStatus } from "@prisma/client";
import { injectable } from "tsyringe";

import { ApiError } from "../../../utils/api-error";
import { PaginationService } from "../../pagination/pagination.service";
import { PrismaService } from "../../prisma/prisma.service";

interface NewsletterSubscriberQuery {
  page: number;
  take: number;
  search?: string;
  status?: NewsletterSubscriberStatus;
  locale?: "id" | "en";
}

const subscriberSelect = {
  id: true,
  email: true,
  locale: true,
  status: true,
  source: true,
  consentAt: true,
  consentVersion: true,
  subscribedAt: true,
  unsubscribedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.NewsletterSubscriberSelect;

@injectable()
export class NewsletterAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pagination: PaginationService,
  ) {}

  // ==========================================
  // 1. SUBSCRIBER LIST + GLOBAL STATISTICS
  // ==========================================
  async getSubscribers(query: NewsletterSubscriberQuery) {
    const { page, take, search, status, locale } = query;

    const where: Prisma.NewsletterSubscriberWhereInput = {
      ...(search && {
        email: {
          contains: search.trim().toLowerCase(),
        },
      }),

      ...(status && { status }),

      ...(locale && { locale }),
    };

    // ==========================================
    // 1. PREPARE SUBSCRIBER QUERIES
    // ==========================================

    const subscribersQuery = this.prisma.newsletterSubscriber.findMany({
      where,

      select: subscriberSelect,

      skip: (page - 1) * take,
      take,

      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

    const filteredCountQuery = this.prisma.newsletterSubscriber.count({
      where,
    });

    const groupedQuery = this.prisma.newsletterSubscriber.groupBy({
      by: ["status"],

      orderBy: {
        status: "asc",
      },

      _count: {
        _all: true as const,
      },
    });

    // ==========================================
    // 2. EXECUTE QUERIES IN TRANSACTION
    // ==========================================

    const [subscribers, filteredCount, grouped] =
      await this.prisma.$transaction([
        subscribersQuery,
        filteredCountQuery,
        groupedQuery,
      ]);

    // ==========================================
    // 3. GLOBAL SUBSCRIBER STATISTICS
    // ==========================================

    const counts: Record<NewsletterSubscriberStatus, number> = {
      PENDING: 0,
      SUBSCRIBED: 0,
      UNSUBSCRIBED: 0,
      BOUNCED: 0,
    };

    for (const group of grouped) {
      counts[group.status] = group._count._all;
    }

    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);

    const activeRate =
      total > 0 ? Number(((counts.SUBSCRIBED / total) * 100).toFixed(1)) : 0;

    // ==========================================
    // 4. RETURN RESPONSE
    // ==========================================

    return {
      data: subscribers,

      meta: this.pagination.generateMeta({
        page,
        take,
        count: filteredCount,
      }),

      stats: {
        total,
        subscribed: counts.SUBSCRIBED,
        pending: counts.PENDING,
        unsubscribed: counts.UNSUBSCRIBED,
        bounced: counts.BOUNCED,
        activeRate,
      },
    };
  }

  // ==========================================
  // 2. ADMIN UNSUBSCRIBE
  // ==========================================
  async unsubscribeSubscriber(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const subscriber = await tx.newsletterSubscriber.findUnique({
        where: { id },
        select: subscriberSelect,
      });

      if (!subscriber) {
        throw new ApiError("Subscriber not found.", 404);
      }

      if (subscriber.status === "UNSUBSCRIBED") {
        return subscriber;
      }

      if (subscriber.status === "BOUNCED") {
        throw new ApiError("This email is already suppressed.", 409);
      }

      const updated = await tx.newsletterSubscriber.updateMany({
        where: {
          id,
          status: {
            in: ["PENDING", "SUBSCRIBED"],
          },
        },

        data: {
          status: "UNSUBSCRIBED",
          unsubscribedAt: new Date(),

          confirmationTokenHash: null,
          confirmationExpiresAt: null,
          unsubscribeTokenHash: null,
        },
      });

      if (updated.count !== 1) {
        throw new ApiError("Subscriber status has changed.", 409);
      }

      return tx.newsletterSubscriber.findUniqueOrThrow({
        where: { id },
        select: subscriberSelect,
      });
    });
  }

  // ==========================================
  // 3. EXPORT CONFIRMED SUBSCRIBERS ONLY
  // ==========================================
  async exportActiveSubscribers(locale?: "id" | "en"): Promise<string> {
    const MAX_EXPORT_ROWS = 10_000;

    const subscribers = await this.prisma.newsletterSubscriber.findMany({
      where: {
        status: "SUBSCRIBED",

        // Hanya subscriber terkonfirmasi
        // dengan timestamp subscription.
        subscribedAt: {
          not: null,
        },

        ...(locale && { locale }),
      },

      select: {
        email: true,
        locale: true,
        source: true,
        consentAt: true,
        consentVersion: true,
        subscribedAt: true,
      },

      orderBy: {
        createdAt: "desc",
      },

      take: MAX_EXPORT_ROWS + 1,
    });

    if (subscribers.length > MAX_EXPORT_ROWS) {
      throw new ApiError("Export exceeds the maximum row limit.", 409);
    }

    // Mencegah CSV formula injection.
    const escapeCsv = (value: string | null | undefined) => {
      let text = value ?? "";

      if (/^\s*[=+\-@\t\r\n]/.test(text)) {
        text = `'${text}`;
      }

      return `"${text.replace(/"/g, '""')}"`;
    };

    const headers = [
      "email",
      "locale",
      "source",
      "consent_at",
      "consent_version",
      "subscribed_at",
    ];

    const rows = subscribers.map((subscriber) =>
      [
        subscriber.email,
        subscriber.locale,
        subscriber.source,
        subscriber.consentAt.toISOString(),
        subscriber.consentVersion,
        subscriber.subscribedAt?.toISOString(),
      ]
        .map(escapeCsv)
        .join(","),
    );

    return [headers.map(escapeCsv).join(","), ...rows].join("\r\n");
  }
}
