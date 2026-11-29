import {
  CrmChannelGroup,
  InvoiceStatus,
  OrderStatus,
  SalesCategory,
} from "@prisma/client";
import { injectable, singleton } from "tsyringe";
import { PrismaService } from "../../../prisma/prisma.service";
import { CurrencyConversionService } from "../../currency/convertionCurrency.service";

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

export function toJakartaDateKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

@singleton()
@injectable()
export class MarketingAttributionSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currencyService?: CurrencyConversionService,
  ) {}

  private async resolveRateToIdr(
    currencyCode: string,
    dateKey: string,
  ): Promise<number> {
    const code = currencyCode.trim().toUpperCase();
    if (!code || code === "IDR") return 1;

    if (this.prisma.dailyExchangeRate) {
      const cached = await this.prisma.dailyExchangeRate.findUnique({
        where: { dateKey_currencyCode: { dateKey, currencyCode: code } },
      });
      if (cached) {
        return Number(cached.rateToIdr);
      }
    }

    let rate = 1;
    if (this.currencyService?.convertCurrency) {
      try {
        const res = await this.currencyService.convertCurrency({
          fromCurrency: code,
          toCurrency: "IDR",
          amount: 1,
        });
        if (typeof res?.rate === "number" && res.rate > 0) {
          rate = res.rate;
        } else if (typeof res?.convertedAmount === "number" && res.convertedAmount > 0) {
          rate = res.convertedAmount;
        }
      } catch (err: any) {
        console.warn(`[FX Lookup Fallback] ${code} -> IDR (${dateKey}):`, err?.message || err);
      }
    }

    if (rate > 0 && this.prisma.dailyExchangeRate) {
      await this.prisma.dailyExchangeRate
        .upsert({
          where: { dateKey_currencyCode: { dateKey, currencyCode: code } },
          update: { rateToIdr: rate },
          create: { dateKey, currencyCode: code, rateToIdr: rate },
        })
        .catch(() => {});
    }

    return rate;
  }

  async syncAttribution(params?: {
    lookbackDays?: number;
    recomputeAll?: boolean;
  }): Promise<{ scannedOrders: number; processedOrders: number }> {
    const lookbackDays = params?.lookbackDays ?? 3;
    const where: any = {
      salesCategory: SalesCategory.SALES,
      isTest: false,
      status: { not: OrderStatus.CANCELLED },
    };

    if (!params?.recomputeAll) {
      const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
      where.invoices = {
        some: {
          status: InvoiceStatus.PAID,
          updatedAt: { gte: since },
        },
      };
    }

    const orders = await this.prisma.order.findMany({
      where,
      select: {
        id: true,
        clientId: true,
        dateOrder: true,
        currencyCode: true,
        totalAmount: true,
        salesCategory: true,
        status: true,
        isTest: true,
        webOrder: { select: { subtotal: true } },
        invoices: {
          select: {
            id: true,
            status: true,
            paidAt: true,
            paymentDate: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    let processedOrders = 0;

    for (const order of orders) {
      const firstInvoice = order.invoices?.[0];
      if (!firstInvoice || firstInvoice.status !== InvoiceStatus.PAID) {
        continue;
      }

      const firstPaidAt =
        firstInvoice.paidAt ||
        firstInvoice.paymentDate ||
        firstInvoice.updatedAt ||
        order.dateOrder;
      const paidDateKey = toJakartaDateKey(firstPaidAt);

      const originalAmount = Number(order.webOrder?.subtotal ?? order.totalAmount ?? 0);
      const rate = await this.resolveRateToIdr(order.currencyCode || "IDR", paidDateKey);
      const revenueIdr = Math.round(originalAmount * rate * 100) / 100;

      const attributionCutoff = new Date(order.dateOrder.getTime() - NINETY_DAYS_MS);
      const cycle = this.prisma.crmLeadCycle
        ? await this.prisma.crmLeadCycle.findFirst({
            where: {
              clientId: order.clientId,
              openedAt: { lte: order.dateOrder, gte: attributionCutoff },
            },
            orderBy: { openedAt: "desc" },
            include: {
              lead: { select: { countryCode: true } },
            },
          })
        : null;

      const priorOrder = await this.prisma.order.findFirst({
        where: {
          clientId: order.clientId,
          id: { not: order.id },
          salesCategory: SalesCategory.SALES,
          isTest: false,
          status: { not: OrderStatus.CANCELLED },
          dateOrder: { lt: order.dateOrder },
          invoices: { some: { status: InvoiceStatus.PAID } },
        },
        select: { id: true },
      });

      const daysFromLeadToPaid = cycle
        ? Math.max(
            0,
            Math.floor((firstPaidAt.getTime() - cycle.openedAt.getTime()) / 86_400_000),
          )
        : null;

      const payload = {
        clientId: order.clientId,
        attributedCycleId: cycle?.id || null,
        firstPaidInvoiceId: firstInvoice.id,
        firstPaidAt,
        paidDateKey,
        orderDate: order.dateOrder,
        currencyCode: (order.currencyCode || "IDR").toUpperCase(),
        originalAmount,
        exchangeRateToIdr: rate,
        revenueIdr,
        isRepeatCustomer: Boolean(priorOrder),
        daysFromLeadToPaid,
        activity: cycle?.activity || null,
        channelGroup: cycle?.channelGroup || CrmChannelGroup.NO_SOURCE,
        platform: cycle?.platform || null,
        utmCampaign: cycle?.utmCampaign || null,
        leadTemperature: cycle?.temperature || null,
        countryCode: cycle?.lead?.countryCode || null,
      };

      await this.prisma.marketingOrderAttribution.upsert({
        where: { orderId: order.id },
        update: payload,
        create: {
          orderId: order.id,
          ...payload,
        },
      });

      processedOrders++;
    }

    return {
      scannedOrders: orders.length,
      processedOrders,
    };
  }
}
