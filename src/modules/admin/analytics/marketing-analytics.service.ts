import {
  CrmActivityType,
  CrmChannelGroup,
  CrmLeadTemperature,
  OrderStatus,
  SalesCategory,
  TransactionType,
} from "@prisma/client";
import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import { LOST_REASONS } from "../crm/helpers/marketingConstants";

export interface MarketingAnalyticsQuery {
  range?: string;
  startDate?: string;
  endDate?: string;
  compare?: boolean;
  activity?: string;
  channelGroup?: string;
  platform?: string;
  campaign?: string;
  temperature?: string;
  country?: string;
}

interface CanonicalPlatformSpec {
  channelGroup: CrmChannelGroup;
  platform: string | null;
  activity: CrmActivityType | null;
  rowLabel: string;
}

const CANONICAL_PLATFORMS: CanonicalPlatformSpec[] = [
  { channelGroup: CrmChannelGroup.ADS, platform: "Google Ads", activity: CrmActivityType.ONLINE, rowLabel: "Ads - Google Ads" },
  { channelGroup: CrmChannelGroup.ADS, platform: "Meta Ads", activity: CrmActivityType.ONLINE, rowLabel: "Ads - Meta Ads" },
  { channelGroup: CrmChannelGroup.ADS, platform: "TikTok Ads", activity: CrmActivityType.ONLINE, rowLabel: "Ads - TikTok Ads" },
  { channelGroup: CrmChannelGroup.SOCIAL_MEDIA, platform: "Instagram", activity: CrmActivityType.ONLINE, rowLabel: "Social - Instagram" },
  { channelGroup: CrmChannelGroup.SOCIAL_MEDIA, platform: "Facebook", activity: CrmActivityType.ONLINE, rowLabel: "Social - Facebook" },
  { channelGroup: CrmChannelGroup.SOCIAL_MEDIA, platform: "TikTok", activity: CrmActivityType.ONLINE, rowLabel: "Social - TikTok" },
  { channelGroup: CrmChannelGroup.SOCIAL_MEDIA, platform: "LinkedIn", activity: CrmActivityType.ONLINE, rowLabel: "Social - LinkedIn" },
  { channelGroup: CrmChannelGroup.SEO, platform: "Google Search", activity: CrmActivityType.ONLINE, rowLabel: "SEO - Google Search" },
  { channelGroup: CrmChannelGroup.SEO, platform: "Google Business Profile", activity: CrmActivityType.ONLINE, rowLabel: "SEO - Google Business Profile" },
  { channelGroup: CrmChannelGroup.REFERRAL, platform: "Other Sites", activity: CrmActivityType.ONLINE, rowLabel: "Referral - Other Sites" },
  { channelGroup: CrmChannelGroup.DIRECT, platform: "Direct", activity: CrmActivityType.ONLINE, rowLabel: "Direct" },
  { channelGroup: CrmChannelGroup.OFFLINE, platform: "Referral by Person", activity: CrmActivityType.OFFLINE, rowLabel: "Offline - Referral by Person" },
  { channelGroup: CrmChannelGroup.OFFLINE, platform: "Existing Customer", activity: CrmActivityType.OFFLINE, rowLabel: "Offline - Existing Customer" },
  { channelGroup: CrmChannelGroup.OFFLINE, platform: "Event / Exhibition", activity: CrmActivityType.OFFLINE, rowLabel: "Offline - Event / Exhibition" },
  { channelGroup: CrmChannelGroup.OFFLINE, platform: "Other", activity: CrmActivityType.OFFLINE, rowLabel: "Offline - Other" },
  { channelGroup: CrmChannelGroup.NO_SOURCE, platform: null, activity: null, rowLabel: "No Source" },
];

const JAKARTA_OFFSET = "+07:00";

function getJakartaDateParts(date: Date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const [y, m, d] = fmt.split("-").map(Number);
  return { y, m, d, isoDate: fmt, monthKey: `${String(y)}-${String(m).padStart(2, "0")}` };
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function resolveJakartaWindow(query: MarketingAnalyticsQuery, now: Date) {
  const { y, m, d } = getJakartaDateParts(now);
  const range = (query.range || "this_month").toLowerCase();

  let start: Date;
  let end: Date = new Date(`${y}-${pad2(m)}-${pad2(d)}T23:59:59.999${JAKARTA_OFFSET}`);

  if (range === "today") {
    start = new Date(`${y}-${pad2(m)}-${pad2(d)}T00:00:00.000${JAKARTA_OFFSET}`);
  } else if (range === "last_month") {
    const prevMonth = m === 1 ? 12 : m - 1;
    const prevYear = m === 1 ? y - 1 : y;
    const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    start = new Date(`${prevYear}-${pad2(prevMonth)}-01T00:00:00.000${JAKARTA_OFFSET}`);
    end = new Date(`${prevYear}-${pad2(prevMonth)}-${pad2(lastDay)}T23:59:59.999${JAKARTA_OFFSET}`);
  } else if (range === "7days" || range === "14days" || range === "30days" || range === "90days") {
    const days = parseInt(range.replace("days", ""), 10);
    start = new Date(end.getTime() - (days - 1) * 86_400_000);
    const sp = getJakartaDateParts(start);
    start = new Date(`${sp.isoDate}T00:00:00.000${JAKARTA_OFFSET}`);
  } else if (range === "1year") {
    start = new Date(`${y - 1}-${pad2(m)}-${pad2(d)}T00:00:00.000${JAKARTA_OFFSET}`);
  } else if (range === "custom" && query.startDate && query.endDate) {
    start = new Date(`${query.startDate.slice(0, 10)}T00:00:00.000${JAKARTA_OFFSET}`);
    end = new Date(`${query.endDate.slice(0, 10)}T23:59:59.999${JAKARTA_OFFSET}`);
  } else {
    // default: this_month
    start = new Date(`${y}-${pad2(m)}-01T00:00:00.000${JAKARTA_OFFSET}`);
  }

  const durationMs = Math.max(86_400_000, end.getTime() - start.getTime() + 1);
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(start.getTime() - durationMs);

  return { start, end, prevStart, prevEnd, range };
}

function round(val: number, decimals = 2) {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function pctDelta(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null) return null;
  if (prev === 0) return curr === 0 ? 0 : null;
  return round(((curr - prev) / Math.abs(prev)) * 100, 1);
}

@injectable()
export class MarketingAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private matchesFilters(
    item: {
      activity?: CrmActivityType | null;
      channelGroup?: CrmChannelGroup;
      platform?: string | null;
      utmCampaign?: string | null;
      temperature?: CrmLeadTemperature | null;
      countryCode?: string | null;
    },
    query: MarketingAnalyticsQuery,
  ): boolean {
    if (query.activity && query.activity !== "ALL" && item.activity !== query.activity) {
      return false;
    }
    if (
      query.channelGroup &&
      query.channelGroup !== "ALL" &&
      item.channelGroup !== query.channelGroup
    ) {
      return false;
    }
    if (query.platform && query.platform !== "ALL") {
      if ((item.platform || "").toLowerCase() !== query.platform.toLowerCase()) {
        return false;
      }
    }
    if (query.campaign && query.campaign !== "ALL") {
      if ((item.utmCampaign || "") !== query.campaign) {
        return false;
      }
    }
    if (query.temperature && query.temperature !== "ALL") {
      if (query.temperature === "NOT_SET") {
        if (item.temperature !== null && item.temperature !== undefined) return false;
      } else if (item.temperature !== query.temperature) {
        return false;
      }
    }
    if (query.country && query.country !== "ALL") {
      const code = (item.countryCode || "UNKNOWN").toUpperCase();
      if (query.country === "DOMESTIC" && code !== "ID") return false;
      if (query.country === "INTERNATIONAL" && (code === "ID" || code === "UNKNOWN")) return false;
      if (
        query.country !== "DOMESTIC" &&
        query.country !== "INTERNATIONAL" &&
        code !== query.country.toUpperCase()
      ) {
        return false;
      }
    }
    return true;
  }

  private resolvePlatformSpec(
    channelGroup?: CrmChannelGroup,
    platform?: string | null,
  ): CanonicalPlatformSpec {
    if (channelGroup === CrmChannelGroup.NO_SOURCE || !channelGroup) {
      return CANONICAL_PLATFORMS[CANONICAL_PLATFORMS.length - 1];
    }
    const found = CANONICAL_PLATFORMS.find(
      (spec) =>
        spec.channelGroup === channelGroup &&
        (spec.platform || "").toLowerCase() === (platform || "").toLowerCase(),
    );
    if (found) return found;

    const byGroup = CANONICAL_PLATFORMS.find((spec) => spec.channelGroup === channelGroup);
    return byGroup || CANONICAL_PLATFORMS[CANONICAL_PLATFORMS.length - 1];
  }

  private resolveFinanceSpendSpec(marketingPlatform?: string | null): CanonicalPlatformSpec {
    const clean = (marketingPlatform || "").trim().toLowerCase();
    if (clean) {
      const matched = CANONICAL_PLATFORMS.find(
        (spec) => (spec.platform || "").toLowerCase() === clean,
      );
      if (matched) return matched;
    }
    return CANONICAL_PLATFORMS.find((s) => s.platform === "Other")!;
  }

  private async fetchPeriodAggregates(
    start: Date,
    end: Date,
    query: MarketingAnalyticsQuery,
    includeBreakdowns: boolean,
  ) {
    const cyclesRaw = await this.prisma.crmLeadCycle.findMany({
      where: { openedAt: { gte: start, lte: end } },
      select: {
        id: true,
        leadId: true,
        clientId: true,
        activity: true,
        channelGroup: true,
        platform: true,
        utmCampaign: true,
        websitePagePath: true,
        temperature: true,
        lostReason: true,
        productCategoryIds: true,
        openedAt: true,
        closedAt: true,
        lead: { select: { countryCode: true } },
      },
    });
    const attributionsRaw = await this.prisma.marketingOrderAttribution.findMany({
      where: { firstPaidAt: { gte: start, lte: end } },
      select: {
        id: true,
        orderId: true,
        clientId: true,
        attributedCycleId: true,
        firstPaidAt: true,
        paidDateKey: true,
        revenueIdr: true,
        isRepeatCustomer: true,
        daysFromLeadToPaid: true,
        activity: true,
        channelGroup: true,
        platform: true,
        utmCampaign: true,
        leadTemperature: true,
        countryCode: true,
      },
    });
    const financeTxsRaw = await this.prisma.financeTransaction.findMany({
      where: {
        type: TransactionType.EXPENSE,
        transactionDate: { gte: start, lte: end },
        category: { isMarketing: true },
      },
      select: {
        id: true,
        amount: true,
        currencyCode: true,
        transactionDate: true,
        category: { select: { marketingPlatform: true } },
      },
    });
    const fxRatesRaw = this.prisma.dailyExchangeRate
      ? await this.prisma.dailyExchangeRate.findMany({
          select: { currencyCode: true, rateToIdr: true },
          orderBy: { dateKey: "desc" },
        })
      : [];

    const cycles = cyclesRaw.filter((c) =>
      this.matchesFilters(
        {
          activity: c.activity,
          channelGroup: c.channelGroup,
          platform: c.platform,
          utmCampaign: c.utmCampaign,
          temperature: c.temperature,
          countryCode: c.lead?.countryCode,
        },
        query,
      ),
    );

    const attributions = attributionsRaw.filter((a) =>
      this.matchesFilters(
        {
          activity: a.activity,
          channelGroup: a.channelGroup,
          platform: a.platform,
          utmCampaign: a.utmCampaign,
          temperature: a.leadTemperature,
          countryCode: a.countryCode,
        },
        query,
      ),
    );

    const latestFx = new Map<string, number>();
    for (const row of fxRatesRaw) {
      const code = row.currencyCode.toUpperCase();
      if (!latestFx.has(code)) latestFx.set(code, Number(row.rateToIdr));
    }

    const filteredTxs = financeTxsRaw
      .map((tx) => {
        const spec = this.resolveFinanceSpendSpec(tx.category?.marketingPlatform);
        const code = (tx.currencyCode || "IDR").toUpperCase();
        const rate = code === "IDR" ? 1 : latestFx.get(code) ?? 1;
        return {
          spec,
          spendIdr: Number(tx.amount || 0) * rate,
        };
      })
      .filter((tx) =>
        this.matchesFilters(
          {
            activity: tx.spec.activity,
            channelGroup: tx.spec.channelGroup,
            platform: tx.spec.platform,
          },
          {
            activity: query.activity,
            channelGroup: query.channelGroup,
            platform: query.platform,
          },
        ),
      );

    const temperatures = { hot: 0, warm: 0, cold: 0, notSet: 0 };
    for (const c of cycles) {
      if (c.temperature === CrmLeadTemperature.HOT) temperatures.hot++;
      else if (c.temperature === CrmLeadTemperature.WARM) temperatures.warm++;
      else if (c.temperature === CrmLeadTemperature.COLD) temperatures.cold++;
      else temperatures.notSet++;
    }

    const leads = cycles.length;
    const paidSales = attributions.length;
    const revenuePaid = round(
      attributions.reduce((sum, a) => sum + Number(a.revenueIdr || 0), 0),
      2,
    );
    const marketingSpend = round(
      filteredTxs.reduce((sum, tx) => sum + tx.spendIdr, 0),
      2,
    );
    const roas = marketingSpend > 0 ? round(revenuePaid / marketingSpend, 2) : null;
    const roi =
      marketingSpend > 0
        ? round(((revenuePaid - marketingSpend) / marketingSpend) * 100, 1)
        : null;
    const costPerLead = leads > 0 ? Math.round(marketingSpend / leads) : null;

    const overview = {
      leads,
      temperatures,
      paidSales,
      revenuePaid,
      marketingSpend,
      roas,
      roi,
      costPerLead,
    };

    if (!includeBreakdowns) {
      return { overview, filterOptions: { campaigns: [], countries: [] } };
    }

    // Section B: Lead Journey + Funnel + Platform stats
    const clientIds = Array.from(
      new Set(cycles.map((c) => c.clientId).filter(Boolean) as string[]),
    );
    const minOpened = cycles.length
      ? new Date(Math.min(...cycles.map((c) => c.openedAt.getTime())))
      : start;

    const quotations =
      clientIds.length > 0
        ? await this.prisma.quotation.findMany({
            where: { clientId: { in: clientIds }, createdAt: { gte: minOpened } },
            select: { clientId: true, createdAt: true },
          })
        : [];
    const orders =
      clientIds.length > 0
        ? await this.prisma.order.findMany({
            where: {
              clientId: { in: clientIds },
              isTest: false,
              status: { not: OrderStatus.CANCELLED },
              dateOrder: { gte: minOpened },
            },
            select: { clientId: true, salesCategory: true, dateOrder: true },
          })
        : [];
    const sampleHistories =
      clientIds.length > 0 && this.prisma.sampleProductHistory
        ? await this.prisma.sampleProductHistory.findMany({
            where: { clientId: { in: clientIds }, date: { gte: minOpened } },
            select: { clientId: true, date: true },
          })
        : [];
    const productCategories = await this.prisma.productCategory.findMany({
      select: { id: true, name_id: true },
    });

    const paidByCycleId = new Map<
      string,
      { revenueIdr: number; daysSum: number; daysCount: number; orderCount: number }
    >();
    for (const attr of attributions) {
      if (!attr.attributedCycleId) continue;
      const cur = paidByCycleId.get(attr.attributedCycleId) || {
        revenueIdr: 0,
        daysSum: 0,
        daysCount: 0,
        orderCount: 0,
      };
      cur.revenueIdr += Number(attr.revenueIdr || 0);
      cur.orderCount++;
      if (typeof attr.daysFromLeadToPaid === "number") {
        cur.daysSum += attr.daysFromLeadToPaid;
        cur.daysCount++;
      }
      paidByCycleId.set(attr.attributedCycleId, cur);
    }

    const inWindow = (dt: Date, opened: Date, closed: Date | null) =>
      dt.getTime() >= opened.getTime() && (!closed || dt.getTime() <= closed.getTime());

    const tempKeys: Array<"HOT" | "WARM" | "COLD" | "NOT_SET"> = [
      "HOT",
      "WARM",
      "COLD",
      "NOT_SET",
    ];
    const tempAgg = new Map<
      string,
      {
        leads: number;
        quotation: number;
        sample: number;
        salesOrder: number;
        paid: number;
        revenue: number;
        daysSum: number;
        daysCount: number;
      }
    >();
    for (const k of tempKeys) {
      tempAgg.set(k, {
        leads: 0,
        quotation: 0,
        sample: 0,
        salesOrder: 0,
        paid: 0,
        revenue: 0,
        daysSum: 0,
        daysCount: 0,
      });
    }

    const platformMap = new Map<
      string,
      {
        spec: CanonicalPlatformSpec;
        leads: number;
        hot: number;
        warm: number;
        cold: number;
        sample: number;
        paidSales: number;
        revenue: number;
        spend: number;
      }
    >();
    for (const spec of CANONICAL_PLATFORMS) {
      platformMap.set(spec.rowLabel, {
        spec,
        leads: 0,
        hot: 0,
        warm: 0,
        cold: 0,
        sample: 0,
        paidSales: 0,
        revenue: 0,
        spend: 0,
      });
    }

    let totalQuotations = 0;
    let totalSamples = 0;
    let totalSalesOrders = 0;
    let totalCyclePaid = 0;

    for (const c of cycles) {
      const hasQuotation =
        Boolean(c.clientId) &&
        quotations.some(
          (q) => q.clientId === c.clientId && inWindow(q.createdAt, c.openedAt, c.closedAt),
        );
      const hasSample =
        Boolean(c.clientId) &&
        (orders.some(
          (o) =>
            o.clientId === c.clientId &&
            o.salesCategory === SalesCategory.SAMPLE &&
            inWindow(o.dateOrder, c.openedAt, c.closedAt),
        ) ||
          sampleHistories.some(
            (s) => s.clientId === c.clientId && inWindow(s.date, c.openedAt, c.closedAt),
          ));
      const hasSalesOrder =
        Boolean(c.clientId) &&
        orders.some(
          (o) =>
            o.clientId === c.clientId &&
            o.salesCategory === SalesCategory.SALES &&
            inWindow(o.dateOrder, c.openedAt, c.closedAt),
        );
      const cyclePaid = paidByCycleId.get(c.id);
      const hasPaid = Boolean(cyclePaid);

      if (hasQuotation) totalQuotations++;
      if (hasSample) totalSamples++;
      if (hasSalesOrder) totalSalesOrders++;
      if (hasPaid) totalCyclePaid++;

      const tKey = c.temperature || "NOT_SET";
      const tRow = tempAgg.get(tKey)!;
      tRow.leads++;
      if (hasQuotation) tRow.quotation++;
      if (hasSample) tRow.sample++;
      if (hasSalesOrder) tRow.salesOrder++;
      if (cyclePaid) {
        tRow.paid++;
        tRow.revenue += cyclePaid.revenueIdr;
        tRow.daysSum += cyclePaid.daysSum;
        tRow.daysCount += cyclePaid.daysCount;
      }

      const spec = this.resolvePlatformSpec(c.channelGroup, c.platform);
      const pRow = platformMap.get(spec.rowLabel)!;
      pRow.leads++;
      if (c.temperature === CrmLeadTemperature.HOT) pRow.hot++;
      else if (c.temperature === CrmLeadTemperature.WARM) pRow.warm++;
      else if (c.temperature === CrmLeadTemperature.COLD) pRow.cold++;
      if (hasSample) pRow.sample++;
    }

    for (const attr of attributions) {
      const spec = this.resolvePlatformSpec(attr.channelGroup, attr.platform);
      const pRow = platformMap.get(spec.rowLabel)!;
      pRow.paidSales++;
      pRow.revenue += Number(attr.revenueIdr || 0);
    }

    for (const tx of filteredTxs) {
      const pRow = platformMap.get(tx.spec.rowLabel)!;
      pRow.spend += tx.spendIdr;
    }

    const stepsRaw = [
      { key: "leads", label: "Leads", count: leads },
      { key: "quotation", label: "Quotation", count: totalQuotations },
      { key: "sample", label: "Sample", count: totalSamples },
      { key: "salesOrder", label: "Sales Order", count: totalSalesOrders },
      { key: "paid", label: "Paid", count: totalCyclePaid },
    ];
    const funnelSteps = stepsRaw.map((step, idx) => {
      const prevCount = idx === 0 ? step.count : stepsRaw[idx - 1].count;
      return {
        ...step,
        pctOfLeads: leads > 0 ? round((step.count / leads) * 100, 1) : 0,
        pctOfPrevStep:
          idx === 0 ? 100 : prevCount > 0 ? round((step.count / prevCount) * 100, 1) : 0,
      };
    });

    const totalTempRow = {
      temperature: "TOTAL",
      label: "Total",
      leads: 0,
      quotation: 0,
      pctQuotation: 0,
      sample: 0,
      pctSample: 0,
      salesOrder: 0,
      pctSalesOrder: 0,
      paid: 0,
      pctPaid: 0,
      revenue: 0,
      avgDaysToPaid: null as number | null,
    };
    let totalDaysSum = 0;
    let totalDaysCount = 0;

    const byTemperature = tempKeys.map((k) => {
      const r = tempAgg.get(k)!;
      totalTempRow.leads += r.leads;
      totalTempRow.quotation += r.quotation;
      totalTempRow.sample += r.sample;
      totalTempRow.salesOrder += r.salesOrder;
      totalTempRow.paid += r.paid;
      totalTempRow.revenue += r.revenue;
      totalDaysSum += r.daysSum;
      totalDaysCount += r.daysCount;
      return {
        temperature: k as string,
        label:
          k === "HOT"
            ? "Hot"
            : k === "WARM"
              ? "Warm"
              : k === "COLD"
                ? "Cold"
                : "Not Set",
        leads: r.leads,
        quotation: r.quotation,
        pctQuotation: r.leads > 0 ? round((r.quotation / r.leads) * 100, 1) : 0,
        sample: r.sample,
        pctSample: r.leads > 0 ? round((r.sample / r.leads) * 100, 1) : 0,
        salesOrder: r.salesOrder,
        pctSalesOrder: r.leads > 0 ? round((r.salesOrder / r.leads) * 100, 1) : 0,
        paid: r.paid,
        pctPaid: r.leads > 0 ? round((r.paid / r.leads) * 100, 1) : 0,
        revenue: round(r.revenue, 2),
        avgDaysToPaid: r.daysCount > 0 ? round(r.daysSum / r.daysCount, 1) : null,
      };
    });
    totalTempRow.pctQuotation =
      totalTempRow.leads > 0 ? round((totalTempRow.quotation / totalTempRow.leads) * 100, 1) : 0;
    totalTempRow.pctSample =
      totalTempRow.leads > 0 ? round((totalTempRow.sample / totalTempRow.leads) * 100, 1) : 0;
    totalTempRow.pctSalesOrder =
      totalTempRow.leads > 0 ? round((totalTempRow.salesOrder / totalTempRow.leads) * 100, 1) : 0;
    totalTempRow.pctPaid =
      totalTempRow.leads > 0 ? round((totalTempRow.paid / totalTempRow.leads) * 100, 1) : 0;
    totalTempRow.revenue = round(totalTempRow.revenue, 2);
    totalTempRow.avgDaysToPaid =
      totalDaysCount > 0 ? round(totalDaysSum / totalDaysCount, 1) : null;
    byTemperature.push(totalTempRow);

    // Section C Breakdowns
    const activityDonut = { ads: 0, organic: 0, offline: 0, noSource: 0 };
    const monthChannelLeadsMap = new Map<
      string,
      {
        month: string;
        ads: number;
        socialMedia: number;
        seo: number;
        referral: number;
        direct: number;
        offline: number;
        noSource: number;
      }
    >();
    const monthChannelRevMap = new Map<
      string,
      {
        month: string;
        ads: number;
        socialMedia: number;
        seo: number;
        referral: number;
        direct: number;
        offline: number;
        noSource: number;
      }
    >();
    const countryCounts = new Map<string, number>();
    const countrySummary = { domestic: 0, international: 0 };
    const websitePageMap = new Map<string, { leads: number; cycleIds: Set<string> }>();
    const paidCycleSet = new Set(
      attributions.map((a) => a.attributedCycleId).filter(Boolean) as string[],
    );

    const ensureMonthBucket = (map: Map<string, any>, month: string) => {
      if (!map.has(month)) {
        map.set(month, {
          month,
          ads: 0,
          socialMedia: 0,
          seo: 0,
          referral: 0,
          direct: 0,
          offline: 0,
          noSource: 0,
        });
      }
      return map.get(month);
    };

    const channelField = (cg: CrmChannelGroup) => {
      if (cg === CrmChannelGroup.ADS) return "ads";
      if (cg === CrmChannelGroup.SOCIAL_MEDIA) return "socialMedia";
      if (cg === CrmChannelGroup.SEO) return "seo";
      if (cg === CrmChannelGroup.REFERRAL) return "referral";
      if (cg === CrmChannelGroup.DIRECT) return "direct";
      if (cg === CrmChannelGroup.OFFLINE) return "offline";
      return "noSource";
    };

    for (const c of cycles) {
      if (c.channelGroup === CrmChannelGroup.ADS) activityDonut.ads++;
      else if (c.channelGroup === CrmChannelGroup.OFFLINE) activityDonut.offline++;
      else if (c.channelGroup === CrmChannelGroup.NO_SOURCE) activityDonut.noSource++;
      else activityDonut.organic++;

      const { monthKey } = getJakartaDateParts(c.openedAt);
      const mb = ensureMonthBucket(monthChannelLeadsMap, monthKey);
      mb[channelField(c.channelGroup)]++;

      const cc = (c.lead?.countryCode || "UNKNOWN").toUpperCase();
      if (cc === "ID") countrySummary.domestic++;
      else if (cc !== "UNKNOWN") countrySummary.international++;
      countryCounts.set(cc, (countryCounts.get(cc) || 0) + 1);

      if (c.websitePagePath) {
        const cur = websitePageMap.get(c.websitePagePath) || {
          leads: 0,
          cycleIds: new Set<string>(),
        };
        cur.leads++;
        cur.cycleIds.add(c.id);
        websitePageMap.set(c.websitePagePath, cur);
      }
    }

    const newVsRepeatMap = new Map<
      string,
      { month: string; newCustomers: number; repeatCustomers: number }
    >();
    for (const a of attributions) {
      const monthKey = a.paidDateKey.slice(0, 7);
      const rb = ensureMonthBucket(monthChannelRevMap, monthKey);
      rb[channelField(a.channelGroup)] += Number(a.revenueIdr || 0);

      if (!newVsRepeatMap.has(monthKey)) {
        newVsRepeatMap.set(monthKey, {
          month: monthKey,
          newCustomers: 0,
          repeatCustomers: 0,
        });
      }
      const nvr = newVsRepeatMap.get(monthKey)!;
      if (a.isRepeatCustomer) nvr.repeatCustomers++;
      else nvr.newCustomers++;
    }

    // Section D Table rows
    const platformPerformance = Array.from(platformMap.values()).map((row) => {
      const spend = round(row.spend, 2);
      const rev = round(row.revenue, 2);
      return {
        channelGroup: row.spec.channelGroup,
        platform: row.spec.platform,
        rowLabel: row.spec.rowLabel,
        leads: row.leads,
        hot: row.hot,
        warm: row.warm,
        cold: row.cold,
        sample: row.sample,
        paidSales: row.paidSales,
        revenue: rev,
        spend,
        costPerLead: row.leads > 0 ? Math.round(spend / row.leads) : null,
        roas: spend > 0 ? round(rev / spend, 2) : null,
        roi: spend > 0 ? round(((rev - spend) / spend) * 100, 1) : null,
      };
    });

    // Section G More Detail
    const lostReasonCounts = new Map<string, number>();
    const prodNameById = new Map(productCategories.map((p) => [p.id, p.name_id]));
    const prodAskedCounts = new Map<string, number>();
    const campaignSet = new Set<string>();
    const countrySet = new Set<string>();

    for (const c of cyclesRaw) {
      if (c.utmCampaign) campaignSet.add(c.utmCampaign);
      if (c.lead?.countryCode) countrySet.add(c.lead.countryCode.toUpperCase());
    }

    for (const c of cycles) {
      if (c.lostReason) {
        lostReasonCounts.set(c.lostReason, (lostReasonCounts.get(c.lostReason) || 0) + 1);
      }
      if (Array.isArray(c.productCategoryIds)) {
        for (const id of c.productCategoryIds as string[]) {
          const name = prodNameById.get(id) || id;
          prodAskedCounts.set(name, (prodAskedCounts.get(name) || 0) + 1);
        }
      }
    }

    const lostReasonLabelMap = new Map<string, string>(
      LOST_REASONS.map((r) => [r.key, r.label]),
    );
    const lostReasons = Array.from(lostReasonCounts.entries())
      .map(([key, count]) => ({
        key,
        label: lostReasonLabelMap.get(key) || key,
        count,
      }))
      .sort((a, b) => b.count - a.count);

    const productsAsked = Array.from(prodAskedCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    const byCountry = Array.from(countryCounts.entries())
      .map(([countryCode, count]) => ({ countryCode, count }))
      .sort((a, b) => b.count - a.count);

    const byWebsitePage = Array.from(websitePageMap.entries())
      .map(([pagePath, info]) => {
        let pagePaidSales = 0;
        for (const cid of info.cycleIds) {
          if (paidCycleSet.has(cid)) pagePaidSales++;
        }
        return { pagePath, leads: info.leads, paidSales: pagePaidSales };
      })
      .sort((a, b) => b.leads - a.leads)
      .slice(0, 20);

    return {
      overview,
      leadJourney: {
        steps: funnelSteps,
        byTemperature,
      },
      breakdowns: {
        byActivityDonut: activityDonut,
        monthlyChannelLeads: Array.from(monthChannelLeadsMap.values()).sort((a, b) =>
          a.month.localeCompare(b.month),
        ),
        monthlyChannelRevenue: Array.from(monthChannelRevMap.values()).sort((a, b) =>
          a.month.localeCompare(b.month),
        ),
        byCountrySummary: countrySummary,
        byCountry,
        byWebsitePage,
      },
      platformPerformance,
      moreDetail: {
        lostReasons,
        productsAsked,
        newVsRepeatMonthly: Array.from(newVsRepeatMap.values()).sort((a, b) =>
          a.month.localeCompare(b.month),
        ),
      },
      filterOptions: {
        campaigns: Array.from(campaignSet).sort(),
        countries: Array.from(countrySet).sort(),
      },
    };
  }

  async getMarketingAnalytics(
    query: MarketingAnalyticsQuery,
    now: Date = new Date(),
  ) {
    const window = resolveJakartaWindow(query, now);
    const current = await this.fetchPeriodAggregates(window.start, window.end, query, true);

    let comparison: Record<string, number | null> | null = null;
    if (query.compare) {
      const prev = await this.fetchPeriodAggregates(
        window.prevStart,
        window.prevEnd,
        query,
        false,
      );
      comparison = {
        leadsDeltaPct: pctDelta(current.overview.leads, prev.overview.leads),
        paidSalesDeltaPct: pctDelta(current.overview.paidSales, prev.overview.paidSales),
        revenuePaidDeltaPct: pctDelta(current.overview.revenuePaid, prev.overview.revenuePaid),
        marketingSpendDeltaPct: pctDelta(
          current.overview.marketingSpend,
          prev.overview.marketingSpend,
        ),
        roasDeltaPct: pctDelta(current.overview.roas, prev.overview.roas),
        roiDeltaPct: pctDelta(current.overview.roi, prev.overview.roi),
        costPerLeadDeltaPct: pctDelta(current.overview.costPerLead, prev.overview.costPerLead),
      };
    }

    return {
      period: {
        range: window.range,
        start: window.start,
        end: window.end,
        prevStart: window.prevStart,
        prevEnd: window.prevEnd,
      },
      overview: current.overview,
      comparison,
      leadJourney: current.leadJourney!,
      breakdowns: current.breakdowns!,
      platformPerformance: current.platformPerformance!,
      moreDetail: current.moreDetail!,
      filterOptions: current.filterOptions,
    };
  }
}
