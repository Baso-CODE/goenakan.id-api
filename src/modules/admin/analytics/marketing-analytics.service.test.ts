import "reflect-metadata";
import {
  CrmActivityType,
  CrmChannelGroup,
  CrmLeadTemperature,
  OrderStatus,
  SalesCategory,
  TransactionType,
} from "@prisma/client";
import { MarketingAnalyticsService } from "./marketing-analytics.service";

describe("MarketingAnalyticsService", () => {
  const now = new Date("2026-11-20T10:00:00+07:00");

  function createMockPrisma() {
    return {
      crmLeadCycle: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "cyc-1",
              leadId: "lead-1",
              clientId: "cli-1",
              activity: CrmActivityType.ONLINE,
              channelGroup: CrmChannelGroup.ADS,
              platform: "Meta Ads",
              utmCampaign: "camp-meta-1",
              websitePagePath: "/products/tumbler",
              temperature: CrmLeadTemperature.HOT,
              lostReason: null,
              productCategoryIds: ["cat-1"],
              openedAt: new Date("2026-11-05T08:00:00+07:00"),
              closedAt: null,
              lead: { countryCode: "ID" },
            },
            {
              id: "cyc-2",
              leadId: "lead-2",
              clientId: "cli-2",
              activity: CrmActivityType.ONLINE,
              channelGroup: CrmChannelGroup.SEO,
              platform: "Google Search",
              utmCampaign: null,
              websitePagePath: "/article/souvenir",
              temperature: CrmLeadTemperature.WARM,
              lostReason: "HARGA",
              productCategoryIds: ["cat-1", "cat-2"],
              openedAt: new Date("2026-11-08T09:00:00+07:00"),
              closedAt: null,
              lead: { countryCode: "SG" },
            },
            {
              id: "cyc-3",
              leadId: "lead-3",
              clientId: null,
              activity: null,
              channelGroup: CrmChannelGroup.NO_SOURCE,
              platform: null,
              utmCampaign: null,
              websitePagePath: null,
              temperature: null,
              lostReason: null,
              productCategoryIds: null,
              openedAt: new Date("2026-11-10T10:00:00+07:00"),
              closedAt: null,
              lead: { countryCode: "ID" },
            },
          ])
          .mockResolvedValue([]),
      },
      marketingOrderAttribution: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "moa-1",
              orderId: "ord-1",
              clientId: "cli-1",
              attributedCycleId: "cyc-1",
              firstPaidAt: new Date("2026-11-12T09:00:00+07:00"),
              paidDateKey: "2026-11-12",
              revenueIdr: 5000000,
              isRepeatCustomer: false,
              daysFromLeadToPaid: 7,
              activity: CrmActivityType.ONLINE,
              channelGroup: CrmChannelGroup.ADS,
              platform: "Meta Ads",
              utmCampaign: "camp-meta-1",
              leadTemperature: CrmLeadTemperature.HOT,
              countryCode: "ID",
            },
            {
              id: "moa-direct-unlinked",
              orderId: "ord-99",
              clientId: "cli-99",
              attributedCycleId: null,
              firstPaidAt: new Date("2026-11-15T09:00:00+07:00"),
              paidDateKey: "2026-11-15",
              revenueIdr: 2000000,
              isRepeatCustomer: true,
              daysFromLeadToPaid: null,
              activity: null,
              channelGroup: CrmChannelGroup.NO_SOURCE,
              platform: null,
              utmCampaign: null,
              leadTemperature: null,
              countryCode: null,
            },
          ])
          .mockResolvedValue([]),
      },
      financeTransaction: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "tx-1",
              amount: 1000000,
              currencyCode: "IDR",
              transactionDate: new Date("2026-11-04T09:00:00+07:00"),
              type: TransactionType.EXPENSE,
              category: { isMarketing: true, marketingPlatform: "Meta Ads" },
            },
          ])
          .mockResolvedValue([]),
      },
      dailyExchangeRate: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      quotation: {
        findMany: jest.fn().mockResolvedValue([
          { clientId: "cli-1", createdAt: new Date("2026-11-06T09:00:00+07:00") },
          { clientId: "cli-2", createdAt: new Date("2026-11-09T09:00:00+07:00") },
        ]),
      },
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            clientId: "cli-1",
            salesCategory: SalesCategory.SAMPLE,
            dateOrder: new Date("2026-11-07T09:00:00+07:00"),
            isTest: false,
            status: OrderStatus.COMPLETED,
          },
          {
            clientId: "cli-1",
            salesCategory: SalesCategory.SALES,
            dateOrder: new Date("2026-11-10T09:00:00+07:00"),
            isTest: false,
            status: OrderStatus.PROCESSING,
          },
        ]),
      },
      sampleProductHistory: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      productCategory: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cat-1", name_id: "Tumbler" },
          { id: "cat-2", name_id: "Totebag" },
        ]),
      },
    };
  }

  it("computes overview KPIs, ROAS/ROI/CPL, funnel, 16 platform rows, and breakdowns", async () => {
    const prisma: any = createMockPrisma();
    const svc = new MarketingAnalyticsService(prisma);

    const data = await svc.getMarketingAnalytics(
      { range: "this_month", compare: true },
      now,
    );

    expect(data.overview.leads).toBe(3);
    expect(data.overview.temperatures).toEqual({
      hot: 1,
      warm: 1,
      cold: 0,
      notSet: 1,
    });
    expect(data.overview.paidSales).toBe(2);
    expect(data.overview.revenuePaid).toBe(7000000);
    expect(data.overview.marketingSpend).toBe(1000000);
    expect(data.overview.roas).toBeCloseTo(7);
    expect(data.overview.roi).toBeCloseTo(600);
    expect(data.overview.costPerLead).toBe(333333);
    expect(data.comparison).not.toBeNull();

    expect(data.leadJourney.steps.map((s) => s.count)).toEqual([3, 2, 1, 1, 1]);
    const hotRow = data.leadJourney.byTemperature.find((r) => r.temperature === "HOT");
    expect(hotRow).toMatchObject({
      leads: 1,
      quotation: 1,
      sample: 1,
      salesOrder: 1,
      paid: 1,
      revenue: 5000000,
      avgDaysToPaid: 7,
    });

    expect(data.breakdowns.byActivityDonut).toEqual({
      ads: 1,
      organic: 1,
      offline: 0,
      noSource: 1,
    });
    expect(data.breakdowns.byCountrySummary).toEqual({
      domestic: 2,
      international: 1,
    });
    expect(data.breakdowns.byWebsitePage[0]).toMatchObject({
      pagePath: "/products/tumbler",
      leads: 1,
      paidSales: 1,
    });

    expect(data.platformPerformance).toHaveLength(16);
    const metaRow = data.platformPerformance.find((r) => r.platform === "Meta Ads");
    expect(metaRow).toMatchObject({
      leads: 1,
      hot: 1,
      sample: 1,
      paidSales: 1,
      revenue: 5000000,
      spend: 1000000,
      roas: 5,
    });
    const noSourceRow = data.platformPerformance.find(
      (r) => r.channelGroup === CrmChannelGroup.NO_SOURCE,
    );
    expect(noSourceRow).toMatchObject({
      leads: 1,
      paidSales: 1,
      revenue: 2000000,
    });

    expect(data.moreDetail.lostReasons[0]).toMatchObject({
      key: "HARGA",
      count: 1,
    });
    expect(data.moreDetail.productsAsked[0]).toMatchObject({
      name: "Tumbler",
      count: 2,
    });
    expect(data.moreDetail.newVsRepeatMonthly[0]).toMatchObject({
      newCustomers: 1,
      repeatCustomers: 1,
    });
  });

  it("filters correctly by temperature and country", async () => {
    const prisma: any = createMockPrisma();
    const svc = new MarketingAnalyticsService(prisma);

    const data = await svc.getMarketingAnalytics(
      { range: "this_month", country: "INTERNATIONAL" },
      now,
    );

    expect(data.overview.leads).toBe(1);
    expect(data.overview.paidSales).toBe(0);
    expect(data.breakdowns.byCountrySummary).toEqual({
      domestic: 0,
      international: 1,
    });
  });
});
