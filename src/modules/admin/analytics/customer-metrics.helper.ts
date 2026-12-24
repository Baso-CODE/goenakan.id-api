import { type AnalyticsFilterQuery, type DateRange, round, wibCalendarDate } from "./analytics.helper";

export const CUSTOMER_SEGMENTS = ["all", "B2B", "B2C"] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];
export type CustomerAnalyticsQuery = AnalyticsFilterQuery & { customerType?: CustomerSegment };

export function parseCustomerSegment(value: unknown): CustomerSegment {
  if (value === undefined) return "all";
  if (typeof value === "string" && CUSTOMER_SEGMENTS.includes(value as CustomerSegment)) {
    return value as CustomerSegment;
  }
  throw new RangeError("Invalid customerType. Allowed: all, B2B, B2C.");
}

type Amount = number | { toString(): string };
type PeriodOrder = {
  id: string;
  clientId: string;
  dateOrder: Date;
  totalAmount: Amount;
  currencyCode: string;
};
type HistoricOrderGroup = {
  clientId: string;
  currencyCode: string;
  _min: { dateOrder: Date | null };
  _max: { dateOrder: Date | null };
  _sum: { totalAmount: Amount | null };
};
type MarketingGroup = {
  currencyCode: string;
  _sum: { amount: Amount | null };
};

type MoneyAccumulator = { total: number; count: number };
type CustomerHistory = { first: Date; last: Date; amounts: Map<string, number> };
type MonthlyAccumulator = {
  month: string; label: string; asOf: Date;
  customers: Map<string, number>;
  newOrders: number; repeatOrders: number;
  newSales: Map<string, MoneyAccumulator>;
  repeatSales: Map<string, MoneyAccumulator>;
};
const DAY_MS = 86_400_000;
const currency = (code: string) => code.trim().toUpperCase();
const sum = (amount: Amount | null) => Number(amount ?? 0);
const daysBetween = (a: Date, b: Date) => (Date.parse(wibCalendarDate(b)) - Date.parse(wibCalendarDate(a))) / DAY_MS;
const percent = (a: number, b: number) => b > 0 ? round(a / b * 100, 2) : null;
const single = (record: Record<string, number | null>) => Object.keys(record).length === 1 ? Object.values(record)[0] : null;

function addSales(map: Map<string, MoneyAccumulator>, code: string, amount: number) {
  const value = map.get(code) ?? { total: 0, count: 0 };
  value.total += amount;
  value.count++;
  map.set(code, value);
}

// Calendar months, including zero-activity months. A partial first/last month
// uses the intersection of the selected range with that calendar month.
function months(range: DateRange): MonthlyAccumulator[] {
  const start = wibCalendarDate(range.start);
  const end = wibCalendarDate(range.end);
  const cursor = new Date(start.slice(0, 7) + "-01T00:00:00Z");
  const result: MonthlyAccumulator[] = [];
  while (cursor.toISOString().slice(0, 7) <= end.slice(0, 7)) {
    const month = cursor.toISOString().slice(0, 7);
    const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", year: "numeric" }).format(cursor);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    const next = new Date(cursor.toISOString().slice(0, 10) + "T00:00:00+07:00");
    result.push({
      month, label, asOf: new Date(Math.min(range.end.getTime(), next.getTime() - 1)),
      customers: new Map(), newOrders: 0, repeatOrders: 0, newSales: new Map(), repeatSales: new Map(),
    });
  }
  return result;
}

/**
 * Scope: existing non-cancelled Order population. "Returning" = >=2
 * orders in a selected calendar month. New/repeat order compares against
 * first lifetime order; a new customer can return in the same month.
 * Churn: >90 WIB calendar days since last order, as of each month end,
 * over customers whose first order was >90 days ago (mature cohort).
 */
export function buildCustomerMetrics(
  orders: readonly PeriodOrder[],
  historical: readonly HistoricOrderGroup[],
  marketing: readonly MarketingGroup[],
  range: DateRange,
  customerType: CustomerSegment,
) {
  const history = new Map<string, CustomerHistory>();
  for (const row of historical) {
    const first = row._min.dateOrder, last = row._max.dateOrder;
    if (!first || !last || last >= range.start) continue;
    const prev = history.get(row.clientId) ?? { first, last, amounts: new Map<string, number>() };
    if (first < prev.first) prev.first = first;
    if (last > prev.last) prev.last = last;
    const code = currency(row.currencyCode);
    prev.amounts.set(code, (prev.amounts.get(code) ?? 0) + sum(row._sum.totalAmount));
    history.set(row.clientId, prev);
  }

  const ordered = [...orders].filter(row => row.dateOrder >= range.start && row.dateOrder <= range.end)
    .sort((a,b) => a.dateOrder.getTime() - b.dateOrder.getTime() || a.id.localeCompare(b.id));
  const buckets = months(range);
  const active = new Set<string>();
  const newCustomers = new Set<string>();
  const returning = new Set<string>();
  const activeByCurrency = new Map<string, Set<string>>();
  let cursor = 0;

  const retention = [];
  const comparison = [];
  for (const bucket of buckets) {
    while (cursor < ordered.length && ordered[cursor].dateOrder <= bucket.asOf) {
      const order = ordered[cursor++];
      const id = order.clientId;
      const code = currency(order.currencyCode);
      const amount = sum(order.totalAmount);
      const previous = history.get(id);
      const isFirst = !previous;
      const status = previous ?? { first: order.dateOrder, last: order.dateOrder, amounts: new Map<string, number>() };
      status.last = order.dateOrder;
      status.amounts.set(code, (status.amounts.get(code) ?? 0) + amount);
      history.set(id, status);
      active.add(id);
      if (!activeByCurrency.has(code)) activeByCurrency.set(code, new Set());
      activeByCurrency.get(code)!.add(id);
      const monthCount = (bucket.customers.get(id) ?? 0) + 1;
      bucket.customers.set(id, monthCount);
      if (monthCount >= 2) returning.add(id);
      if (isFirst) {
        newCustomers.add(id);
        bucket.newOrders++;
        addSales(bucket.newSales, code, amount);
      } else {
        bucket.repeatOrders++;
        addSales(bucket.repeatSales, code, amount);
      }
    }
    let eligible = 0, churned = 0;
    for (const customer of history.values()) {
      if (daysBetween(customer.first, bucket.asOf) <= 90) continue;
      eligible++;
      if (daysBetween(customer.last, bucket.asOf) > 90) churned++;
    }
    const repeatCustomers = [...bucket.customers.values()].filter(count => count >= 2).length;
    retention.push({
      month: bucket.month, label: bucket.label, activeCustomers: bucket.customers.size, repeatCustomers,
      eligibleCustomers: eligible, churnedCustomers: churned,
      repeatRate: percent(repeatCustomers, bucket.customers.size),
      churnRate: percent(churned, eligible),
      asOf: wibCalendarDate(bucket.asOf),
    });

    const averageSalesByCurrency: Record<string, {new: number | null; repeat: number | null}> = {};
    for (const code of new Set([...bucket.newSales.keys(), ...bucket.repeatSales.keys()])) {
      const n = bucket.newSales.get(code), r = bucket.repeatSales.get(code);
      averageSalesByCurrency[code] = { new: n ? round(n.total / n.count) : null, repeat: r ? round(r.total / r.count) : null };
    }
    const currencies = Object.keys(averageSalesByCurrency);
    const singleCurrency = currencies.length === 1 ? averageSalesByCurrency[currencies[0]] : undefined;
    const total = bucket.newOrders + bucket.repeatOrders;
    const newOrderPct = percent(bucket.newOrders, total);
    comparison.push({
      month: bucket.month, label: bucket.label, totalOrders: total,
      newOrderCount: bucket.newOrders, repeatOrderCount: bucket.repeatOrders,
      newOrderPct, repeatOrderPct: newOrderPct === null ? null : round(100 - newOrderPct, 2),
      avgSalesNew: singleCurrency?.new ?? null, avgSalesRepeat: singleCurrency?.repeat ?? null,
      averageSalesByCurrency,
    });
  }

  // Observed lifetime revenue per currently active buying cohort, by currency,
  // through period end. It is not a prediction of future customer lifetime.
  const clvByCurrency: Record<string, number> = {};
  for (const [code, ids] of activeByCurrency) {
    let lifetimeRevenue = 0;
    for (const id of ids) lifetimeRevenue += history.get(id)!.amounts.get(code) ?? 0;
    clvByCurrency[code] = round(lifetimeRevenue / ids.size);
  }

  // Finance currently has no B2B/B2C attribution. Never divide company-wide
  // spend by only a segment's new customers. Do not sum different currencies.
  const marketingByCurrency: Record<string, number> = {};
  const cacByCurrency: Record<string, number | null> = {};
  const cacReason = customerType !== "all" ? "segment_unattributed" :
    marketing.length === 0 ? "no_marketing_cost" :
      newCustomers.size === 0 ? "no_new_customers" : null;
  if (customerType === "all") {
    for (const row of marketing) {
      const code = currency(row.currencyCode);
      marketingByCurrency[code] = (marketingByCurrency[code] ?? 0) + sum(row._sum.amount);
    }
    for (const [code, amount] of Object.entries(marketingByCurrency)) {
      cacByCurrency[code] = newCustomers.size > 0 ? round(amount / newCustomers.size) : null;
    }
  }
  return {
    metrics: {
      newCustomer: newCustomers.size, returningCustomer: returning.size, totalUniqueCustomer: active.size,
      clv: single(clvByCurrency), clvByCurrency,
      cac: single(cacByCurrency), cacByCurrency, cacReason,
      totalMarketingCost: single(marketingByCurrency), marketingByCurrency,
    },
    retention,
    comparison,
  };
}
