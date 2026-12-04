import type { Prisma } from "@prisma/client";

import {
  hasValidGAClientId,
  isWithinGA4EventWindow,
} from "./whatsapp-attribution.helper";

export type QuotationTrackingStatus = "SENT" | "ACCEPTED";

type Attribution = {
  ga_client_id?: string | null;
  ga_session_id?: string | number | null;
};

interface BuildQuotationEventInput {
  quotationId: string;
  quotationNumber: string;
  status: QuotationTrackingStatus;
  attribution: Prisma.JsonValue | null;
  timestamp: Date;
  value: number;
  currency: string;
}

export function buildQuotationTrackingEvent(input: BuildQuotationEventInput) {
  if (
    input.currency !== "IDR" ||
    !Number.isFinite(input.value) ||
    input.value < 0 ||
    !hasValidGAClientId(input.attribution) ||
    !isWithinGA4EventWindow(input.timestamp)
  ) {
    return null;
  }

  const attribution = input.attribution as Attribution;

  const clientId = attribution.ga_client_id!;

  const eventName =
    input.status === "SENT" ? "qualify_lead" : "close_convert_lead";

  const params: Record<string, unknown> = {
    quotation_id: input.quotationId,
    quotation_number: input.quotationNumber,

    value: input.value,
    currency: "IDR",

    engagement_time_msec: 1,
  };

  const sessionId = attribution.ga_session_id;

  if (sessionId != null && /^\d+$/.test(String(sessionId))) {
    params.session_id = Number(sessionId);
  }

  return {
    eventKey: `ga4:${eventName}:quotation:${input.quotationId}`,
    eventName,
    destination: "GA4" as const,

    payload: {
      client_id: clientId,

      timestamp_micros: input.timestamp.getTime() * 1000,

      events: [
        {
          name: eventName,
          params,
        },
      ],
    } as Prisma.InputJsonValue,
  };
}
