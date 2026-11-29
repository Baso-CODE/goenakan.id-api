import "reflect-metadata";
import { CrmActivityType, CrmChannelGroup, CrmLeadTemperature, InvoiceStatus, OrderStatus, SalesCategory } from "@prisma/client";
import { MarketingAttributionSyncService } from "./marketingAttributionSync.service";

describe("MarketingAttributionSyncService", () => {
  it("excludes test/cancelled/sample/unpaid orders, converts non-IDR at paidAt rate, and attributes to latest <=90d cycle", async () => {
    const cycleOpened = new Date("2026-10-15T08:00:00Z");
    const orderDate = new Date("2026-11-10T10:00:00Z");
    const firstPaidAt = new Date("2026-11-12T04:00:00Z"); // 2026-11-12 WIB

    const prisma: any = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ord-valid-usd",
            clientId: "cli-1",
            dateOrder: orderDate,
            currencyCode: "USD",
            totalAmount: 100,
            salesCategory: SalesCategory.SALES,
            status: OrderStatus.PROCESSING,
            isTest: false,
            webOrder: null,
            invoices: [
              { id: 10, status: InvoiceStatus.PAID, paidAt: firstPaidAt, paymentDate: null, createdAt: firstPaidAt, updatedAt: firstPaidAt },
            ],
          },
          {
            id: "ord-unpaid",
            clientId: "cli-1",
            dateOrder: orderDate,
            currencyCode: "IDR",
            totalAmount: 500000,
            salesCategory: SalesCategory.SALES,
            status: OrderStatus.PENDING,
            isTest: false,
            webOrder: null,
            invoices: [
              { id: 11, status: InvoiceStatus.UNPAID, paidAt: null, paymentDate: null, createdAt: orderDate, updatedAt: orderDate },
            ],
          },
        ]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      dailyExchangeRate: {
        findUnique: jest.fn().mockResolvedValue({ rateToIdr: 16000 }),
        upsert: jest.fn(),
      },
      crmLeadCycle: {
        findFirst: jest.fn().mockResolvedValue({
          id: "cyc-recent",
          activity: CrmActivityType.ONLINE,
          channelGroup: CrmChannelGroup.ADS,
          platform: "Google Ads",
          utmCampaign: "camp-1",
          temperature: CrmLeadTemperature.HOT,
          openedAt: cycleOpened,
          lead: { countryCode: "US" },
        }),
      },
      marketingOrderAttribution: {
        upsert: jest.fn().mockResolvedValue({}),
      },
    };

    const currencySvc: any = {
      convertCurrency: jest.fn(),
    };

    const svc = new MarketingAttributionSyncService(prisma, currencySvc);
    const result = await svc.syncAttribution({ recomputeAll: true });

    expect(result.processedOrders).toBe(1);
    expect(prisma.marketingOrderAttribution.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.marketingOrderAttribution.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: "ord-valid-usd" },
        create: expect.objectContaining({
          orderId: "ord-valid-usd",
          attributedCycleId: "cyc-recent",
          channelGroup: CrmChannelGroup.ADS,
          platform: "Google Ads",
          revenueIdr: 1600000,
          exchangeRateToIdr: 16000,
          paidDateKey: "2026-11-12",
          isRepeatCustomer: false,
        }),
      }),
    );
  });

  it("uses webOrder.subtotal and falls back to NO_SOURCE when no cycle within 90 days", async () => {
    const firstPaidAt = new Date("2026-11-20T03:00:00Z");
    const prisma: any = {
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ord-web-idr",
            clientId: "cli-2",
            dateOrder: new Date("2026-11-19T10:00:00Z"),
            currencyCode: "IDR",
            totalAmount: 1150000,
            salesCategory: SalesCategory.SALES,
            status: OrderStatus.COMPLETED,
            isTest: false,
            webOrder: { subtotal: 1000000 },
            invoices: [
              { id: 22, status: InvoiceStatus.PAID, paidAt: firstPaidAt, paymentDate: null, createdAt: firstPaidAt, updatedAt: firstPaidAt },
            ],
          },
        ]),
        findFirst: jest.fn().mockResolvedValue({ id: "ord-prev" }),
      },
      dailyExchangeRate: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
      },
      crmLeadCycle: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      marketingOrderAttribution: {
        upsert: jest.fn().mockResolvedValue({}),
      },
    };

    const svc = new MarketingAttributionSyncService(prisma, {} as any);
    await svc.syncAttribution({ recomputeAll: true });

    expect(prisma.marketingOrderAttribution.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          attributedCycleId: null,
          channelGroup: CrmChannelGroup.NO_SOURCE,
          originalAmount: 1000000,
          revenueIdr: 1000000,
          isRepeatCustomer: true,
        }),
      }),
    );
  });
});
