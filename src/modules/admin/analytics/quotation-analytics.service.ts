import type { Prisma } from "@prisma/client";
import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import { AnalyticsFilterQuery, calculateDateRange } from "./analytics.helper";
import {
  QUOTATION_SCOPE, quotationCohortWhere, quotationEvidence, summarizeQuotationEvidence,
  type QuotationListQuery,
} from "./quotation-metrics.helper";

const evidenceSelect = (generatedAt: Date) => ({
  id: true,
  status: true,
  clientId: true,
  orderId: true,
  createdAt: true,
  firstSentAt: true,
  firstAcceptedAt: true,
  resultingOrders: {
    where: { status: { not: "CANCELLED" }, createdAt: { lte: generatedAt } },
    select: { id: true, clientId: true, salesCategory: true, status: true, createdAt: true },
  },
} satisfies Prisma.QuotationSelect);

@injectable()
export class QuotationAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getQuotationAnalytics(query: AnalyticsFilterQuery) {
    const period = calculateDateRange(query);
    const generatedAt = new Date();
    const quotations = await this.prisma.quotation.findMany({
      where: quotationCohortWhere(period),
      select: evidenceSelect(generatedAt),
    });
    return {
      quotationScope: QUOTATION_SCOPE,
      ...summarizeQuotationEvidence(quotations, generatedAt),
      period, generatedAt,
    };
  }

  async getQuotationList({status, period, page, limit}: QuotationListQuery) {
    const generatedAt = new Date();
    const where = quotationCohortWhere(period, status);
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.quotation.count({ where }),
      this.prisma.quotation.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          ...evidenceSelect(generatedAt),
          quotationNumber: true,
          date: true,
          client: { select: {
            custCode: true, type: true,
            b2b: { select: { companyName: true } },
            b2c: { select: { name: true } },
          } },
        },
      }),
    ]);
    return {
      quotationScope: QUOTATION_SCOPE,
      status, period, generatedAt,
      items: rows.map(row => {
        const evidence = quotationEvidence(row, generatedAt);
        return {
          id: row.id,
          quotationNumber: row.quotationNumber,
          status: row.status,
          createdAt: row.createdAt,
          date: row.date,
          customerCode: row.client?.custCode ?? null,
          customerName: (row.client?.type === "B2B" ? row.client.b2b?.companyName : row.client?.b2c?.name) ?? null,
          sampleOrders: evidence.sampleOrders,
          salesOrders: evidence.salesOrders,
          // Lead times expose actual eligible durations only, never estimated timestamps.
          sendingDays: evidence.sendingDays,
          sampleDays: evidence.sampleDays,
          salesDays: evidence.salesDays,
        };
      }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
}
