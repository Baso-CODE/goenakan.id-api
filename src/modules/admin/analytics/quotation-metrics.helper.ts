import type { Prisma } from "@prisma/client";
import type { DateRange } from "./analytics.helper";

export const QUOTATION_SCOPE = "quotations-created-at-direct-conversion-v1" as const;
export const QUOTATION_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "FOLLOW_UP", "EXPIRED", "CANCELLED"] as const;
export type QuotationStatusValue = (typeof QUOTATION_STATUSES)[number];
export type QuotationListStatus = QuotationStatusValue | "ALL";
const DAY_MS = 86_400_000;

export interface QuotationListQuery {
  status: QuotationListStatus;
  period: DateRange;
  page: number;
  limit: number;
}

export function parseQuotationListQuery(query: Record<string, unknown>): QuotationListQuery {
  const status = query.status;
  if (typeof status !== "string" ||
      (status !== "ALL" && !QUOTATION_STATUSES.includes(status as QuotationStatusValue))) {
    throw new RangeError("Invalid quotation status");
  }
  const instant = (value: unknown, name: string) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
      throw new RangeError(name + " must be a UTC ISO timestamp");
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw new RangeError("Invalid " + name);
    return date;
  };
  const start = instant(query.periodStart, "periodStart");
  const end = instant(query.periodEnd, "periodEnd");
  if (start > end || end.getTime() - start.getTime() > 367 * DAY_MS) {
    throw new RangeError("Invalid or oversized quotation period");
  }
  const integer = (raw: unknown, fallback: number, max: number, label: string) => {
    if (raw === undefined) return fallback;
    if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) throw new RangeError("Invalid " + label);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value > max) throw new RangeError("Invalid " + label);
    return value;
  };
  const page = integer(query.page, 1, 100_000, "page");
  const limit = integer(query.limit, 20, 100, "limit");
  if ((page - 1) * limit > 100_000) throw new RangeError("Requested offset is too large");
  return { status: status as QuotationListStatus, period: { start, end }, page, limit };
}

/** GAR-DASH1 used createdAt, not editable document date. Keep both metrics and list on that cohort. */
export function quotationCohortWhere(period: DateRange, status: QuotationListStatus = "ALL"): Prisma.QuotationWhereInput {
  return {
    createdAt: { gte: period.start, lte: period.end },
    ...(status === "ALL" ? {} : { status }),
  };
}

export interface QuotationEvidence {
  id: string;
  status: QuotationStatusValue;
  clientId: string | null;
  orderId: string | null;
  createdAt: Date;
  firstSentAt: Date | null;
  firstAcceptedAt: Date | null;
  resultingOrders: {
    id: string;
    clientId: string;
    salesCategory: string;
    status: string;
    createdAt: Date;
  }[];
}

const validDate = (value: Date | null): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());
const days = (start: Date, end: Date) => (end.getTime() - start.getTime()) / DAY_MS;

/** Only direct, explicit Order.referenceQuotationId links qualify (via resultingOrders).
 * No reverse legacy relation, matching by customer/amount alone, or guessed milestone dates.
 * Order creation and milestone evidence is current through generatedAt, consistent with GAR-DASH1.
 */
export function quotationEvidence(row: QuotationEvidence, generatedAt: Date) {
  const creationValid = validDate(row.createdAt);
  const validMilestone = (value: Date | null): value is Date =>
    creationValid && validDate(value) && value >= row.createdAt && value <= generatedAt;
  const sent = validMilestone(row.firstSentAt) ? row.firstSentAt : null;
  const accepted = validMilestone(row.firstAcceptedAt) ? row.firstAcceptedAt : null;
  const orders = row.resultingOrders.filter(o => o.status !== "CANCELLED" && validDate(o.createdAt) && o.createdAt <= generatedAt);
  const qualified = orders.filter(o => creationValid && row.clientId !== null && o.clientId === row.clientId &&
    o.createdAt >= row.createdAt && (o.salesCategory === "SAMPLE" || o.salesCategory === "SALES"));
  const sample = qualified.filter(o => o.salesCategory === "SAMPLE");
  const sales = qualified.filter(o => o.salesCategory === "SALES");
  const firstAfter = (items: typeof qualified) => {
    if (!accepted) return null;
    const first = items.reduce<Date | null>((earliest, item) =>
      item.createdAt >= accepted && (!earliest || item.createdAt < earliest) ? item.createdAt : earliest, null);
    return first ? days(accepted, first) : null;
  };
  return {
    sampleOrders: sample.length,
    salesOrders: sales.length,
    sendingDays: sent ? days(row.createdAt, sent) : null,
    sampleDays: firstAfter(sample),
    salesDays: firstAfter(sales),
    missingSendingMilestone: !sent && ["SENT", "FOLLOW_UP", "ACCEPTED", "REJECTED", "EXPIRED"].includes(row.status),
    missingAcceptanceMilestone: !accepted && (row.status === "ACCEPTED" || qualified.length > 0),
    invalidLinkedOrders: orders.length - qualified.length,
    legacyReferenceWithoutDirectOrders: row.orderId !== null && qualified.length === 0,
  };
}

export function summarizeQuotationEvidence(rows: QuotationEvidence[], generatedAt: Date) {
  const counts: Record<QuotationStatusValue, number> = {
    DRAFT: 0, SENT: 0, ACCEPTED: 0, REJECTED: 0, FOLLOW_UP: 0, EXPIRED: 0, CANCELLED: 0,
  };
  let totalSampleOrders = 0, totalSalesOrders = 0, convertedToSample = 0, convertedToSales = 0;
  const sending: number[] = [], sample: number[] = [], sales: number[] = [];
  const quality = { missingSendingMilestone: 0, missingAcceptanceMilestone: 0, invalidLinkedOrders: 0,
    legacyReferenceWithoutDirectOrders: 0, acceptedWithoutDirectOrders: 0, sampleConversionsWithoutLeadTime: 0, salesConversionsWithoutLeadTime: 0 };
  for (const row of rows) {
    counts[row.status]++;
    const result = quotationEvidence(row, generatedAt);
    totalSampleOrders += result.sampleOrders;
    totalSalesOrders += result.salesOrders;
    if (result.sampleOrders > 0) convertedToSample++;
    if (result.salesOrders > 0) convertedToSales++;
    // A genuine 0 is valid. Only null represents no evidence.
    if (result.sendingDays !== null) sending.push(result.sendingDays);
    if (result.sampleDays !== null) sample.push(result.sampleDays);
    if (result.salesDays !== null) sales.push(result.salesDays);
    quality.missingSendingMilestone += Number(result.missingSendingMilestone);
    quality.missingAcceptanceMilestone += Number(result.missingAcceptanceMilestone);
    quality.invalidLinkedOrders += result.invalidLinkedOrders;
    quality.legacyReferenceWithoutDirectOrders += Number(result.legacyReferenceWithoutDirectOrders);
    if (row.status === "ACCEPTED" && result.sampleOrders + result.salesOrders === 0) quality.acceptedWithoutDirectOrders++;
    if (result.sampleOrders > 0 && result.sampleDays === null) quality.sampleConversionsWithoutLeadTime++;
    if (result.salesOrders > 0 && result.salesDays === null) quality.salesConversionsWithoutLeadTime++;
  }
  // Preserve positive sub-day durations and sub-percent rates until presentation (not rounding to 0.0 here).
  const average = (values: number[]) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
  const rate = (n: number) => rows.length ? n / rows.length * 100 : null;
  return {
    metrics: {
      totalQuotation: rows.length,
      draft: counts.DRAFT, sent: counts.SENT, accepted: counts.ACCEPTED, rejected: counts.REJECTED,
      followUp: counts.FOLLOW_UP, expired: counts.EXPIRED, cancelled: counts.CANCELLED,
      totalSampleOrders, totalSalesOrders, convertedToSample, convertedToSales,
      avgSendingLeadTimeDays: average(sending),
      avgAcceptedToSampleDays: average(sample),
      avgAcceptedToSalesDays: average(sales),
      quotationToSampleRate: rate(totalSampleOrders),
      quotationToSalesRate: rate(totalSalesOrders),
      uniqueSampleConversionRate: rate(convertedToSample),
      uniqueSalesConversionRate: rate(convertedToSales),
      sendingLeadTimeCount: sending.length, sampleLeadTimeCount: sample.length, salesLeadTimeCount: sales.length,
    },
    quality,
  };
}
