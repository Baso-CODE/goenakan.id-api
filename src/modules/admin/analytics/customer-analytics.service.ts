import { OrderStatus, Prisma, TransactionType } from "@prisma/client";
import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import { calculateDateRange } from "./analytics.helper";
import { buildCustomerBreakdown } from "./customer-breakdown.helper";
import { buildCustomerMetrics, parseCustomerSegment, type CustomerAnalyticsQuery } from "./customer-metrics.helper";

@injectable()
export class CustomerAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getCustomerAnalytics(query: CustomerAnalyticsQuery) {
    const range = calculateDateRange(query);
    const { start, end } = range;
    const customerType = parseCustomerSegment(query.customerType);

    // Use the same authoritative Client.type and non-cancelled status
    // predicate for period activity and all prior history. Preserve existing
    // order-category/status scope; this is not a paid-order-only report.
    const baseWhere: Prisma.OrderWhereInput = {
      status: { not: OrderStatus.CANCELLED },
      ...(customerType === "all" ? {} : { client: { is: { type: customerType } } }),
    };

    const [orders, history, marketing] = await Promise.all([
      this.prisma.order.findMany({
        where: { ...baseWhere, dateOrder: { gte: start, lte: end } },
        select: {
          id: true, clientId: true, dateOrder: true, totalAmount: true, currencyCode: true,
          purchaseChannel: { select: { id: true, name: true } },
          client: {
            select: {
              type: true,
              b2b: { select: { country: true, province: true, city: true } },
              b2c: { select: { country: true, province: true, city: true } },
            },
          },
        },
        orderBy: [{ dateOrder: "asc" }, { id: "asc" }],
      }),
      // One grouped query instead of transferring every historical order or
      // issuing one database query per month/customer. It includes customers
      // with no new order in the selected period for churn measurement.
      this.prisma.order.groupBy({
        by: ["clientId", "currencyCode"],
        where: { ...baseWhere, dateOrder: { lt: start } },
        _min: { dateOrder: true },
        _max: { dateOrder: true },
        _sum: { totalAmount: true },
      }),
      customerType === "all"
        ? this.prisma.financeTransaction.groupBy({
            by: ["currencyCode"],
            where: {
              transactionDate: { gte: start, lte: end },
              type: TransactionType.EXPENSE,
              category: { isMarketing: true },
            },
            _sum: { amount: true },
          })
        : Promise.resolve([]),
    ]);

    const core = buildCustomerMetrics(orders, history, marketing, range, customerType);
    const breakdown = buildCustomerBreakdown(orders, range);
    return {
      customerType,
      metrics: core.metrics,
      graphs: {
        retention: core.retention,
        comparison: core.comparison,
        channelOrders: breakdown.channelOrders,
      },
      regionData: breakdown.regionData,
      period: range,
    };
  }
}
