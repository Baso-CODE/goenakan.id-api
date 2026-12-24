import {
  OrderStatus,
  ProductionStatus,
  QuotationStatus,
  SalesCategory,
  ShipmentStatus,
} from "@prisma/client";
import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import {
  AnalyticsFilterQuery,
  calculateDateRange,
  getDateKey,
  getDateSortKey,
  getRangeDays,
  incrementMap,
  round,
} from "./analytics.helper";
import {
  calculateCategoryAverages,
  LogisticsCategory,
  resolveCombinedCategory,
  resolveLogisticsCategory,
} from "./logistics-averages.helper";
import {
  operationStageWhere, PIPELINE_SCOPE, type OperationOrdersQuery,
} from "./operations-drilldown.helper";
import { calculateTradeAverages, type TradeAverages } from "./operations-trade-averages.helper";
// =========================================================================
// TYPE DEFINITIONS
// =========================================================================

interface OpsAnalyticsResult {
  logistics: {
    pipelineScope: typeof PIPELINE_SCOPE;
    tradeAverages: TradeAverages;
    metrics: {
      production: number; // Open Sales Orders with IN_PRODUCTION
      packaging: number; // Open Sales Orders with PREPARED
      shipping: number; // Open Sales Orders with inbound DISPATCHED/IN_TRANSIT
      sendToCustomer: number; // Open Sales Orders with outbound in progress/partial arrival
      complete: number; // Order COMPLETED
    };
    averages: {
      avgProductionDays: number | null;
      avgShippingDays: number | null;
      avgFulfillmentDays: number | null;

      avgProductionImportDays: number | null;
      avgShippingImportDays: number | null;

      avgProductionDomesticDays: number | null;
      avgShippingDomesticDays: number | null;

      productionImportCount: number;
      shippingImportCount: number;

      productionDomesticCount: number;
      shippingDomesticCount: number;

      unclassifiedProductionCount: number;
      unclassifiedShippingCount: number;
    };
    lateDeliveries: {
      byMonth: Array<{ label: string; value: number }>;
      byVendor: Array<{ label: string; value: number }>;
      byProduct: Array<{ label: string; value: number }>;
    };
  };
  sample: {
    totalSample: number;
    totalCost: number | null;
    convertedCustomer: number;
    conversionRate: number;
    returnOfSample: number | null;
    avgFollowUpsBeforeConversion: number | null;
  };
  quotation: {
    draft: number;
    sent: number;
    followUp: number;
    accepted: number;
    rejected: number;
    expired: number;
    cancelled: number;
    avgLeadTimeDays: number | null;
    conversionRate: number; // accepted / sent
  };
  period: { start: Date; end: Date };
}

// =========================================================================
// SERVICE
// =========================================================================

@injectable()
export class OpsAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getOpsAnalytics(
    query: AnalyticsFilterQuery,
  ): Promise<OpsAnalyticsResult> {
    const range = calculateDateRange(query);

    // Jalankan paralel untuk performa
    const [logistics, sample, quotation] = await Promise.all([
      this.getLogisticsData(range),
      this.getSampleData(range),
      this.getQuotationData(range),
    ]);

    return {
      logistics,
      sample,
      quotation,
      period: range,
    };
  }

  /** Read only. Count and paginated results use the same predicate as the card. */
  async getOperationOrders(query: OperationOrdersQuery) {
    const { stage, period, page, limit } = query;
    const where = operationStageWhere(stage, period);
    const [total, orders] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        select: {
          id: true, orderNumber: true, dateOrder: true, status: true,
          client: { select: { custCode: true, type: true,
            b2b: { select: { companyName: true } },
            b2c: { select: { name: true } },
          } },
        },
        orderBy: [{ dateOrder: "desc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      stage, period, pipelineScope: PIPELINE_SCOPE,
      items: orders.map(order => ({
        id: order.id, orderNumber: order.orderNumber, dateOrder: order.dateOrder, status: order.status,
        customerCode: order.client.custCode,
        customerName: (order.client.type === "B2B" ? order.client.b2b?.companyName : order.client.b2c?.name) ?? null,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  // =======================================================================
  // LOGISTICS
  // =======================================================================
  private async getLogisticsData(range: { start: Date; end: Date }) {
    const { start, end } = range;
    const rangeDays = getRangeDays(range);

    // Count unique sales orders, exactly the same criteria as the drill-down.
    const [productionCount, packagingCount, shippingCount, sendToCustCount, completeCount] = await Promise.all([
      this.prisma.order.count({ where: operationStageWhere("production", range) }),
      this.prisma.order.count({ where: operationStageWhere("packaging", range) }),
      this.prisma.order.count({ where: operationStageWhere("shipping", range) }),
      this.prisma.order.count({ where: operationStageWhere("sendToCustomer", range) }),
      this.prisma.order.count({ where: operationStageWhere("complete", range) }),
    ]);

    // Trade metrics use a Sales Order cohort, not a tracker-weighted average.
    // Filter on dateOrder, then only use completed evidence through period end.
    const tradeOrders = await this.prisma.order.findMany({
      where: {
        salesCategory: SalesCategory.SALES,
        status: { not: OrderStatus.CANCELLED },
        dateOrder: { gte: start, lte: end },
      },
      select: {
        id: true, dateOrder: true, status: true,
        client: { select: { type: true, b2b: { select: { country: true } }, b2c: { select: { country: true } } } },
        webOrder: { select: { shippingAddress: true } },
        products: { select: { id: true, quantity: true } },
        productionTrackers: {
          where: { replacementOrderId: null },
          select: {
            orderProductId: true, step: true, quantity: true, status: true, startDate: true, endDate: true,
            vendor: { select: { country: true } },
          },
        },
        purchaseOrderItems: {
          where: {
            replacementOrderId: null, quantityPurchase: { gt: 0 },
            purchaseOrder: { expenseCategory: "PRODUCT", status: { in: ["APPROVED", "SENT", "COMPLETED"] }, poDate: { lte: end } },
          },
          select: { purchaseOrder: { select: { vendor: { select: { country: true } } } } },
        },
        shipments: {
          where: { replacementOrderId: null, type: "OUTBOUND", status: { not: "CANCELLED" } },
          select: {
            type: true, status: true, step: true, departureDate: true, arrivalDate: true,
            items: { select: { orderProductId: true, quantity: true } },
          },
        },
      },
    });
    const tradeAverages = calculateTradeAverages(tradeOrders, range);

    // ==========================================
    // 2. AVERAGE PRODUCTION & SHIPPING DAYS
    // ==========================================
    const [completedProductions, arrivedShipments] = await Promise.all([
      // ==========================================
      // COMPLETED PRODUCTION
      // ==========================================
      this.prisma.productionTracker.findMany({
        where: {
          status: ProductionStatus.COMPLETED,

          startDate: {
            not: null,
          },

          endDate: {
            not: null,
            gte: start,
            lte: end,
          },
        },

        select: {
          id: true,
          startDate: true,
          endDate: true,

          vendor: {
            select: {
              country: true,
            },
          },
        },
      }),

      // ==========================================
      // ARRIVED SHIPMENTS
      // ==========================================
      this.prisma.shipment.findMany({
        where: {
          status: ShipmentStatus.ARRIVED,

          departureDate: {
            not: null,
          },

          arrivalDate: {
            not: null,
            gte: start,
            lte: end,
          },
        },

        select: {
          id: true,
          departureDate: true,
          arrivalDate: true,

          order: {
            select: {
              dateOrder: true,
            },
          },

          items: {
            select: {
              orderProduct: {
                select: {
                  productionTrackers: {
                    where: {
                      status: ProductionStatus.COMPLETED,
                      endDate: {
                        not: null,
                      },
                    },

                    select: {
                      endDate: true,

                      vendor: {
                        select: {
                          country: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    // ==========================================
    // 2A. PRODUCTION CATEGORY BREAKDOWN
    // ==========================================
    const productionRecords = completedProductions.map((production) => ({
      start: production.startDate,
      end: production.endDate,

      category: resolveLogisticsCategory(production.vendor?.country),
    }));

    const productionAverages = calculateCategoryAverages(productionRecords);

    // ==========================================
    // 2B. SHIPPING CATEGORY BREAKDOWN
    // ==========================================
    const shippingRecords = arrivedShipments.map((shipment) => {
      let category: LogisticsCategory = "UNKNOWN";

      const departureDate = shipment.departureDate;

      if (departureDate && shipment.items.length > 0) {
        const itemCategories = shipment.items.map((item) => {
          const productions = item.orderProduct.productionTrackers.filter(
            (production) =>
              production.endDate !== null &&
              production.endDate <= departureDate,
          );

          const vendorCountries = productions.map(
            (production) => production.vendor?.country,
          );

          return resolveCombinedCategory(vendorCountries);
        });

        // Shipment hanya diklasifikasikan jika
        // semua produknya mempunyai kategori
        // yang sama dan dapat diketahui.
        if (itemCategories.every((value) => value === "IMPORT")) {
          category = "IMPORT";
        } else if (itemCategories.every((value) => value === "DOMESTIC")) {
          category = "DOMESTIC";
        }
      }

      return {
        start: shipment.departureDate,
        end: shipment.arrivalDate,
        category,
      };
    });

    const shippingAverages = calculateCategoryAverages(shippingRecords);

    // ==========================================
    // 2C. EXISTING GLOBAL AVERAGES
    // ==========================================
    // Dipertahankan untuk kompatibilitas API.

    const avgProductionDays = this.calculateAvgDays(
      completedProductions
        .filter((production) => production.startDate && production.endDate)
        .map((production) => ({
          start: production.startDate!,
          end: production.endDate!,
        })),
    );

    const avgShippingDays = this.calculateAvgDays(
      arrivedShipments
        .filter((shipment) => shipment.departureDate && shipment.arrivalDate)
        .map((shipment) => ({
          start: shipment.departureDate!,
          end: shipment.arrivalDate!,
        })),
    );

    // Pertahankan perhitungan fulfillment lama,
    // termasuk shipment ARRIVED tanpa departureDate.
    const fulfillmentData = await this.prisma.shipment.findMany({
      where: {
        status: ShipmentStatus.ARRIVED,
        arrivalDate: {
          not: null,
          gte: start,
          lte: end,
        },
      },
      select: {
        arrivalDate: true,
        order: {
          select: {
            dateOrder: true,
          },
        },
      },
    });

    const avgFulfillmentDays = this.calculateAvgDays(
      fulfillmentData
        .filter((shipment) => shipment.order?.dateOrder && shipment.arrivalDate)
        .map((shipment) => ({
          start: shipment.order!.dateOrder,
          end: shipment.arrivalDate!,
        })),
    );

    // ==========================================
    // 2D. IMPORT & DOMESTIC RESULTS
    // ==========================================
    const avgProductionImportDays = productionAverages.importDays;

    const avgProductionDomesticDays = productionAverages.domesticDays;

    const avgShippingImportDays = shippingAverages.importDays;

    const avgShippingDomesticDays = shippingAverages.domesticDays;

    // 3. Late deliveries dari ProductionTracker
    // CATATAN: Skema saat ini belum punya field targetDate/deadline.
    // Setelah schema diupdate dengan field `targetEndDate` di ProductionTracker,
    // logic di bawah akan otomatis bekerja. Sementara return empty array.
    const lateProductions: Array<{
      endDate: Date | null;
      order: { dateOrder: Date } | null;
      orderProduct: { product: { name: string } | null } | null;
      vendor: { companyName: string } | null;
    }> = [];

    // TODO: Aktifkan setelah schema ditambah `targetEndDate` field
    // const lateProductions = await this.prisma.productionTracker.findMany({
    //   where: {
    //     status: ProductionStatus.COMPLETED,
    //     endDate: { not: null, gte: start, lte: end },
    //     targetEndDate: { not: null },
    //     // Filter: endDate lebih besar dari targetEndDate
    //   },
    //   select: {
    //     endDate: true,
    //     targetEndDate: true,
    //     order: { select: { dateOrder: true } },
    //     orderProduct: { select: { product: { select: { name: true } } } },
    //     vendor: { select: { companyName: true } },
    //   },
    // });

    const lateByMonthMap = new Map<string, number>();
    const lateByMonthSort = new Map<string, string>();
    const lateByVendorMap = new Map<string, number>();
    const lateByProductMap = new Map<string, number>();

    for (const lp of lateProductions) {
      if (!lp.endDate) continue;
      const dateKey = getDateKey(lp.endDate, rangeDays);
      const sortKey = getDateSortKey(lp.endDate, rangeDays);
      lateByMonthSort.set(dateKey, sortKey);
      incrementMap(lateByMonthMap, dateKey, 1);

      if (lp.vendor) {
        incrementMap(lateByVendorMap, lp.vendor.companyName, 1);
      }
      if (lp.orderProduct?.product) {
        incrementMap(lateByProductMap, lp.orderProduct.product.name, 1);
      }
    }

    const lateByMonth = Array.from(lateByMonthMap.entries())
      .map(([label, value]) => ({
        label,
        value,
        sortKey: lateByMonthSort.get(label) || "",
      }))
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .map(({ label, value }) => ({ label, value }));

    const lateByVendor = Array.from(lateByVendorMap.entries())
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    const lateByProduct = Array.from(lateByProductMap.entries())
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    return {
      pipelineScope: PIPELINE_SCOPE,
      tradeAverages,
      metrics: {
        production: productionCount,
        packaging: packagingCount,
        shipping: shippingCount,
        sendToCustomer: sendToCustCount,
        complete: completeCount,
      },

      averages: {
        // Existing averages
        avgProductionDays,
        avgShippingDays,
        avgFulfillmentDays,

        // Import averages
        avgProductionImportDays,
        avgShippingImportDays,

        // Domestic averages
        avgProductionDomesticDays,
        avgShippingDomesticDays,

        // Import records
        productionImportCount: productionAverages.importCount,

        shippingImportCount: shippingAverages.importCount,

        // Domestic records
        productionDomesticCount: productionAverages.domesticCount,

        shippingDomesticCount: shippingAverages.domesticCount,

        // Unclassified records
        unclassifiedProductionCount: productionAverages.unknownCount,

        unclassifiedShippingCount: shippingAverages.unknownCount,
      },

      lateDeliveries: {
        byMonth: lateByMonth,
        byVendor: lateByVendor,
        byProduct: lateByProduct,
      },
    };
  }

  // =======================================================================
  // SAMPLE - gabungan Order(salesCategory: SAMPLE) + OrderSampleFollowUp
  // =======================================================================
  private async getSampleData(range: { start: Date; end: Date }) {
    const { start, end } = range;

    // 1. Ambil semua order kategori SAMPLE di period
    const sampleOrders = await this.prisma.order.findMany({
      where: {
        salesCategory: SalesCategory.SAMPLE,
        dateOrder: { gte: start, lte: end },
        status: { not: OrderStatus.CANCELLED },
      },
      select: {
        id: true,
        clientId: true,
        totalAmount: true,
        cashflowSummary: {
          select: { totalCost: true },
        },
        sampleFollowUps: {
          select: { id: true, isDone: true },
        },
      },
    });

    const totalSample = sampleOrders.length;

    // 2. Total cost dari cashflowSummary (kalau ada)
    let totalCost = 0;
    let hasCostData = false;
    for (const so of sampleOrders) {
      if (so.cashflowSummary && so.cashflowSummary.length > 0) {
        hasCostData = true;
        totalCost += so.cashflowSummary.reduce(
          (sum, cs) => sum + Number(cs.totalCost),
          0,
        );
      }
    }

    // 3. Converted customer: client yang setelah dapat sample, melakukan order SALES
    const sampleClientIds = Array.from(
      new Set(
        sampleOrders.map((o) => o.clientId).filter((id): id is string => !!id),
      ),
    );

    let convertedCustomer = 0;
    if (sampleClientIds.length > 0) {
      const salesOrdersAfterSample = await this.prisma.order.findMany({
        where: {
          clientId: { in: sampleClientIds },
          salesCategory: SalesCategory.SALES,
          status: { not: OrderStatus.CANCELLED },
          // Tidak filter dateOrder karena konversi bisa terjadi kapan saja setelah sample
        },
        select: { clientId: true },
        distinct: ["clientId"],
      });
      convertedCustomer = salesOrdersAfterSample.length;
    }

    const conversionRate =
      sampleClientIds.length > 0
        ? (convertedCustomer / sampleClientIds.length) * 100
        : 0;

    // 4. Return of Sample (ROI): revenue dari converted customers / total cost
    let returnOfSample: number | null = null;
    if (hasCostData && totalCost > 0 && convertedCustomer > 0) {
      const convertedRevenue = await this.prisma.order.aggregate({
        where: {
          clientId: { in: sampleClientIds },
          salesCategory: SalesCategory.SALES,
          status: { not: OrderStatus.CANCELLED },
        },
        _sum: { totalAmount: true },
      });
      const revenue = Number(convertedRevenue._sum.totalAmount || 0);
      returnOfSample = revenue / totalCost;
    }

    // 5. Average follow-ups before conversion (proxy untuk effort)
    let avgFollowUpsBeforeConversion: number | null = null;
    if (sampleOrders.length > 0) {
      const totalFollowUps = sampleOrders.reduce(
        (sum, so) => sum + so.sampleFollowUps.length,
        0,
      );
      avgFollowUpsBeforeConversion = round(
        totalFollowUps / sampleOrders.length,
        1,
      );
    }

    return {
      totalSample,
      totalCost: hasCostData ? totalCost : null,
      convertedCustomer,
      conversionRate: round(conversionRate, 1),
      returnOfSample: returnOfSample !== null ? round(returnOfSample, 2) : null,
      avgFollowUpsBeforeConversion,
    };
  }

  // =======================================================================
  // QUOTATION
  // =======================================================================
  private async getQuotationData(range: { start: Date; end: Date }) {
    const { start, end } = range;

    // Group by status untuk count
    const statusCounts = await this.prisma.quotation.groupBy({
      by: ["status"],
      where: { createdAt: { gte: start, lte: end } },
      _count: { _all: true },
    });

    const counts: Record<QuotationStatus, number> = {
      DRAFT: 0,
      SENT: 0,
      FOLLOW_UP: 0,
      ACCEPTED: 0,
      REJECTED: 0,
      EXPIRED: 0,
      CANCELLED: 0,
    };

    for (const sc of statusCounts) {
      counts[sc.status] = sc._count._all;
    }

    // Lead time: pakai followUps untuk akurasi
    // Lead time = waktu dari quotation dibuat sampai status ACCEPTED
    // Pakai followUps[].date terakhir untuk yang ACCEPTED sebagai approximasi
    const acceptedQuotations = await this.prisma.quotation.findMany({
      where: {
        status: QuotationStatus.ACCEPTED,
        createdAt: { gte: start, lte: end },
      },
      select: {
        createdAt: true,
        updatedAt: true,
        followUps: {
          select: { date: true },
          orderBy: { date: "desc" },
          take: 1,
        },
      },
    });

    let totalLeadTimeDays = 0;
    let leadTimeCount = 0;

    for (const q of acceptedQuotations) {
      // Prefer followUps terakhir, fallback ke updatedAt
      const acceptedDate = q.followUps[0]?.date || q.updatedAt;
      const diffMs = acceptedDate.getTime() - q.createdAt.getTime();
      if (diffMs >= 0) {
        totalLeadTimeDays += diffMs / (1000 * 60 * 60 * 24);
        leadTimeCount++;
      }
    }

    const avgLeadTimeDays =
      leadTimeCount > 0 ? round(totalLeadTimeDays / leadTimeCount, 1) : null;

    // Conversion rate
    const totalSentOrAfter =
      counts.SENT +
      counts.FOLLOW_UP +
      counts.ACCEPTED +
      counts.REJECTED +
      counts.EXPIRED;
    const conversionRate =
      totalSentOrAfter > 0 ? (counts.ACCEPTED / totalSentOrAfter) * 100 : 0;

    return {
      draft: counts.DRAFT,
      sent: counts.SENT,
      followUp: counts.FOLLOW_UP,
      accepted: counts.ACCEPTED,
      rejected: counts.REJECTED,
      expired: counts.EXPIRED,
      cancelled: counts.CANCELLED,
      avgLeadTimeDays,
      conversionRate: round(conversionRate, 1),
    };
  }

  // =======================================================================
  // HELPER: hitung rata-rata hari antara start dan end
  // =======================================================================

  private calculateAvgDays(
    pairs: Array<{
      start: Date;
      end: Date;
    }>,
  ): number | null {
    let totalDays = 0;
    let validCount = 0;

    for (const pair of pairs) {
      const diffMs = pair.end.getTime() - pair.start.getTime();

      if (!Number.isFinite(diffMs) || diffMs < 0) {
        continue;
      }

      totalDays += diffMs / (1000 * 60 * 60 * 24);

      validCount++;
    }

    if (validCount === 0) {
      return null;
    }

    return round(totalDays / validCount, 1);
  }
}
