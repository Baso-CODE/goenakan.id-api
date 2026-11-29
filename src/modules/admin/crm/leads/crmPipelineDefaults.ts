export const PIPELINE_EVENT_KEYS = [
  "QUOTATION_SENT",
  "QUOTATION_ACCEPTED",
  "QUOTATION_LOST",
  "ORDER_CREATED",
  "INVOICE_PAID",
  "PRODUCTION_STARTED",
  "PRODUCTION_COMPLETED",
  "SHIPMENT_DISPATCHED",
  "SHIPMENT_ARRIVED",
  "ORDER_COMPLETED",
  "ORDER_CANCELLED",
] as const;

export type PipelineEventKey = (typeof PIPELINE_EVENT_KEYS)[number];

export type PipelineEventMap = Record<PipelineEventKey, string | null>;

export const DEFAULT_PIPELINE_EVENT_MAP: PipelineEventMap = {
  QUOTATION_SENT: "QUOTATION_SENT",
  QUOTATION_ACCEPTED: "WON",
  QUOTATION_LOST: "LOST",
  ORDER_CREATED: "WON",
  INVOICE_PAID: "WON",
  PRODUCTION_STARTED: "IN_PRODUCTION",
  PRODUCTION_COMPLETED: "IN_PRODUCTION",
  SHIPMENT_DISPATCHED: "SHIPPED",
  SHIPMENT_ARRIVED: "CLOSED",
  ORDER_COMPLETED: "CLOSED",
  ORDER_CANCELLED: "LOST",
};

/**
 * Normalizes raw JSON event-mapping configuration against known ERP event keys.
 */
export function normalizePipelineEventMap(raw: unknown): PipelineEventMap {
  const result: PipelineEventMap = { ...DEFAULT_PIPELINE_EVENT_MAP };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    for (const key of PIPELINE_EVENT_KEYS) {
      if (key in obj) {
        const val = obj[key];
        result[key] = typeof val === "string" && val.trim() ? val.trim() : null;
      }
    }
  }
  return result;
}
