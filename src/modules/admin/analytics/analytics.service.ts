import { inject, injectable } from "tsyringe";

import { AnalyticsFilterQuery } from "./analytics.helper";

import { CustomerAnalyticsService } from "./customer-analytics.service";
import type { CustomerAnalyticsQuery } from "./customer-metrics.helper";
import { MarketingAnalyticsQuery, MarketingAnalyticsService } from "./marketing-analytics.service";
import { OpsAnalyticsService } from "./ops-analytics.service";
import type { OperationOrdersQuery } from "./operations-drilldown.helper";
import type { QuotationListQuery } from "./quotation-metrics.helper";
import { QuotationAnalyticsService } from "./quotation-analytics.service";
import { SalesOverviewService } from "./sales-overview.service";
import { SalesPerformanceService } from "./sales-performance.service";
import {
  SampleAnalyticsService,
  type SampleAnalyticsQuery,
} from "./sample-analytics.service";

export type { AnalyticsFilterQuery } from "./analytics.helper";

@injectable()
export class AnalyticsService {
  constructor(
    @inject(SalesOverviewService)
    private readonly salesOverviewService: SalesOverviewService,

    @inject(CustomerAnalyticsService)
    private readonly customerAnalyticsService: CustomerAnalyticsService,

    @inject(OpsAnalyticsService)
    private readonly opsAnalyticsService: OpsAnalyticsService,

    @inject(QuotationAnalyticsService)
    private readonly quotationAnalyticsService: QuotationAnalyticsService,

    @inject(SalesPerformanceService)
    public readonly salesPerformance: SalesPerformanceService,

    @inject(MarketingAnalyticsService)
    private readonly marketingAnalyticsService: MarketingAnalyticsService,

    @inject(SampleAnalyticsService)
    private readonly sampleAnalyticsService: SampleAnalyticsService,
  ) {}

  getMarketingAnalyticsData(query: MarketingAnalyticsQuery) {
    return this.marketingAnalyticsService.getMarketingAnalytics(query);
  }

  getSalesOverviewData(query: AnalyticsFilterQuery) {
    return this.salesOverviewService.getSalesOverview(query);
  }

  getCustomerAnalyticsData(query: CustomerAnalyticsQuery) {
    return this.customerAnalyticsService.getCustomerAnalytics(query);
  }

  getOpsAnalyticsData(query: AnalyticsFilterQuery) {
    return this.opsAnalyticsService.getOpsAnalytics(query);
  }

  getOperationOrders(query: OperationOrdersQuery) {
    return this.opsAnalyticsService.getOperationOrders(query);
  }

  getQuotationAnalyticsData(query: AnalyticsFilterQuery) {
    return this.quotationAnalyticsService.getQuotationAnalytics(query);
  }

  getQuotationList(query: QuotationListQuery) {
    return this.quotationAnalyticsService.getQuotationList(query);
  }

  getSampleAnalyticsData(query: SampleAnalyticsQuery) {
    return this.sampleAnalyticsService.getSampleAnalytics(query);
  }
}
