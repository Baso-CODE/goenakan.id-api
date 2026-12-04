import type { Prisma } from "@prisma/client";
import { percent } from "../../newsletter-delivery/analytics";
import { PrismaService } from "../../prisma/prisma.service";

// ==========================================
// 1. INDIVIDUAL CAMPAIGN ENGAGEMENT REPORT
// ==========================================

export async function engagementReport(
  prisma: PrismaService,
  where: Prisma.NewsletterCampaignRecipientWhereInput,
) {
  const accepted: Prisma.NewsletterCampaignRecipientWhereInput = {
    ...where,
    status: "ACCEPTED",
  };

  const tracked: Prisma.NewsletterCampaignRecipientWhereInput = {
    ...accepted,
    trackingTokenHash: {
      not: null,
    },
  };

  const [eligible, trackingAccepted, opens, clicks, oneClickUnsubscribes] =
    await prisma.$transaction([
      prisma.newsletterCampaignRecipient.count({
        where: accepted,
      }),

      prisma.newsletterCampaignRecipient.count({
        where: tracked,
      }),

      prisma.newsletterCampaignRecipient.count({
        where: {
          ...tracked,
          firstOpenedAt: {
            not: null,
          },
        },
      }),

      prisma.newsletterCampaignRecipient.count({
        where: {
          ...tracked,
          firstClickedAt: {
            not: null,
          },
        },
      }),

      prisma.newsletterCampaignRecipient.count({
        where: {
          ...tracked,
          oneClickUnsubscribedAt: {
            not: null,
          },
        },
      }),
    ]);

  return {
    accepted: eligible,
    trackingAccepted,

    uniqueOpens: trackingAccepted ? opens : null,
    uniqueClicks: trackingAccepted ? clicks : null,

    oneClickUnsubscribes: trackingAccepted ? oneClickUnsubscribes : null,

    openRate: percent(opens, trackingAccepted),
    clickRate: percent(clicks, trackingAccepted),

    deliveryRate: null,
    delivered: null,
    bounced: null,
    complaints: null,
  };
}

// ==========================================
// 2. CAMPAIGN ANALYTICS OVERVIEW
// ==========================================

// Campaign cohort uses scheduledAt.
// Metrics represent lifetime totals of matching campaigns.

export async function overviewReport(
  prisma: PrismaService,
  filter: {
    from: Date;
    to: Date;
    locale?: "id" | "en";
  },
) {
  const campaigns = await prisma.newsletterCampaign.findMany({
    where: {
      scheduledAt: {
        gte: filter.from,
        lt: filter.to,
      },

      ...(filter.locale
        ? {
            locale: filter.locale,
          }
        : {}),
    },

    select: {
      id: true,
      name: true,
      locale: true,
      status: true,
      scheduledAt: true,
    },

    orderBy: [
      {
        scheduledAt: "desc",
      },
      {
        id: "asc",
      },
    ],

    take: 501,
  });

  if (campaigns.length > 500) {
    return null;
  }

  if (campaigns.length === 0) {
    return {
      from: filter.from.toISOString(),
      to: filter.to.toISOString(),
      rows: [],
    };
  }

  const campaignIds = campaigns.map((campaign) => campaign.id);

  const where: Prisma.NewsletterCampaignRecipientWhereInput = {
    campaignId: {
      in: campaignIds,
    },
  };

  const tracked: Prisma.NewsletterCampaignRecipientWhereInput = {
    ...where,

    status: "ACCEPTED",

    trackingTokenHash: {
      not: null,
    },
  };

  // ==========================================
  // 3. BUILD AGGREGATION QUERIES
  // ==========================================

  const statusesQuery = prisma.newsletterCampaignRecipient.groupBy({
    by: ["campaignId", "status"],

    where,

    orderBy: [
      {
        campaignId: "asc",
      },
      {
        status: "asc",
      },
    ],

    _count: {
      _all: true as const,
    },
  });

  const trackedQuery = prisma.newsletterCampaignRecipient.groupBy({
    by: ["campaignId"],

    where: tracked,

    orderBy: {
      campaignId: "asc",
    },

    _count: {
      _all: true as const,
    },
  });

  const opensQuery = prisma.newsletterCampaignRecipient.groupBy({
    by: ["campaignId"],

    where: {
      ...tracked,

      firstOpenedAt: {
        not: null,
      },
    },

    orderBy: {
      campaignId: "asc",
    },

    _count: {
      _all: true as const,
    },
  });

  const clicksQuery = prisma.newsletterCampaignRecipient.groupBy({
    by: ["campaignId"],

    where: {
      ...tracked,

      firstClickedAt: {
        not: null,
      },
    },

    orderBy: {
      campaignId: "asc",
    },

    _count: {
      _all: true as const,
    },
  });

  const unsubscribesQuery = prisma.newsletterCampaignRecipient.groupBy({
    by: ["campaignId"],

    where: {
      ...tracked,

      oneClickUnsubscribedAt: {
        not: null,
      },
    },

    orderBy: {
      campaignId: "asc",
    },

    _count: {
      _all: true as const,
    },
  });

  // ==========================================
  // 4. EXECUTE QUERIES IN TRANSACTION
  // ==========================================

  const [statuses, trackedRows, openRows, clickRows, unsubRows] =
    await prisma.$transaction([
      statusesQuery,
      trackedQuery,
      opensQuery,
      clicksQuery,
      unsubscribesQuery,
    ]);

  // ==========================================
  // 5. MAP AGGREGATION RESULTS
  // ==========================================

  const index = (
    rows: {
      campaignId: string;
      _count: {
        _all: number;
      };
    }[],
  ): Map<string, number> => {
    return new Map(rows.map((row) => [row.campaignId, row._count._all]));
  };

  const trackedByCampaign = index(trackedRows);
  const opensByCampaign = index(openRows);
  const clicksByCampaign = index(clickRows);
  const unsubscribesByCampaign = index(unsubRows);

  const countsByCampaign = new Map<string, Record<string, number>>();

  for (const row of statuses) {
    const counts = countsByCampaign.get(row.campaignId) ?? {};

    counts[row.status] = row._count._all;

    countsByCampaign.set(row.campaignId, counts);
  }

  // ==========================================
  // 6. BUILD CAMPAIGN REPORT
  // ==========================================

  const rows = campaigns.map((campaign) => {
    const counts = countsByCampaign.get(campaign.id) ?? {};

    const trackingAccepted = trackedByCampaign.get(campaign.id) ?? 0;

    const opens = opensByCampaign.get(campaign.id) ?? 0;

    const clicks = clicksByCampaign.get(campaign.id) ?? 0;

    const oneClickUnsubscribes = unsubscribesByCampaign.get(campaign.id) ?? 0;

    return {
      ...campaign,

      total: Object.values(counts).reduce((total, count) => total + count, 0),

      accepted: counts.ACCEPTED ?? 0,
      failed: counts.FAILED ?? 0,
      unknown: counts.UNKNOWN ?? 0,
      skipped: counts.SKIPPED ?? 0,

      trackingAccepted,

      uniqueOpens: trackingAccepted ? opens : null,

      uniqueClicks: trackingAccepted ? clicks : null,

      oneClickUnsubscribes: trackingAccepted ? oneClickUnsubscribes : null,

      openRate: percent(opens, trackingAccepted),

      clickRate: percent(clicks, trackingAccepted),
    };
  });

  return {
    from: filter.from.toISOString(),
    to: filter.to.toISOString(),
    rows,
  };
}
