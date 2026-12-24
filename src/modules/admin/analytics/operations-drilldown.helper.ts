import type { Prisma } from "@prisma/client";
import type { DateRange } from "./analytics.helper";

export const OPERATION_STAGES = ["production", "packaging", "shipping", "sendToCustomer", "complete"] as const;
export type OperationStage = (typeof OPERATION_STAGES)[number];
export const PIPELINE_SCOPE = "sales-orders-by-order-date-v1" as const;
const DAY_MS = 86_400_000;

export interface OperationOrdersQuery {
  stage: OperationStage;
  period: DateRange;
  page: number;
  limit: number;
}

/** Accept only the exact UTC instant boundaries returned by the metrics API.
 * Do not recalculate a preset or normalize the dates a second time. */
export function parseOperationOrdersQuery(query: Record<string, unknown>): OperationOrdersQuery {
  const stage = query.stage;
  if (typeof stage !== "string" || !OPERATION_STAGES.includes(stage as OperationStage)) {
    throw new RangeError("Invalid operations stage");
  }
  const instant = (value: unknown, name: string) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
      throw new RangeError(name + " must be a UTC ISO timestamp");
    }
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
      throw new RangeError("Invalid " + name);
    }
    return parsed;
  };
  const start = instant(query.periodStart, "periodStart");
  const end = instant(query.periodEnd, "periodEnd");
  // A legacy ISO range may span parts of 367 days after normalization.
  if (start > end || (end.getTime() - start.getTime()) > 367 * DAY_MS) {
    throw new RangeError("Invalid or oversized operations period");
  }
  const integer = (value: unknown, fallback: number, max: number, name: string) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) throw new RangeError("Invalid " + name);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number > max) throw new RangeError("Invalid " + name);
    return number;
  };
  const page = integer(query.page, 1, 100_000, "page");
  const limit = integer(query.limit, 20, 100, "limit");
  if ((page - 1) * limit > 100_000) throw new RangeError("Requested offset is too large");
  return { stage: stage as OperationStage, period: { start, end }, page, limit };
}

/**
 * One source of truth for metric count and row query.
 * Count distinct Orders (not trackers/shipments), selected by Order.dateOrder,
 * using their CURRENT stage. Partial orders can have multiple active stages.
 * No inferred packaging dates or historical state based on updatedAt.
 */
export function operationStageWhere(stage: OperationStage, range: DateRange): Prisma.OrderWhereInput {
  const base: Prisma.OrderWhereInput = {
    salesCategory: "SALES",
    dateOrder: { gte: range.start, lte: range.end },
  };
  if (stage === "complete") return { ...base, status: "COMPLETED" };
  const open: Prisma.OrderWhereInput = { ...base, status: { notIn: ["CANCELLED", "COMPLETED"] } };
  switch (stage) {
    case "production":
      return { ...open, productionTrackers: { some: { status: "IN_PRODUCTION", replacementOrderId: null } } };
    case "packaging":
      // The existing schema only exposes PREPARED, not a separate packaging state.
      return { ...open, shipments: { some: { status: "PREPARED", replacementOrderId: null } } };
    case "shipping":
      return { ...open, shipments: { some: { type: "INBOUND", status: { in: ["DISPATCHED", "IN_TRANSIT"] }, replacementOrderId: null } } };
    case "sendToCustomer":
      // ARRIVED on an open order is a partial/outbound arrival awaiting completion.
      return { ...open, shipments: { some: { type: "OUTBOUND", status: { in: ["DISPATCHED", "IN_TRANSIT", "ARRIVED"] }, replacementOrderId: null } } };
    default: {
      const exhaustive: never = stage;
      throw new RangeError("Unknown operations stage: " + exhaustive);
    }
  }
}
