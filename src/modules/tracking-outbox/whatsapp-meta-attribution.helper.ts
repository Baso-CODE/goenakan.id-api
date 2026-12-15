import type { Prisma } from "@prisma/client";
import { normalizeMetaCookie, resolveMetaFbc } from "./meta-purchase.helper";
import { getAttributionCutoff } from "./whatsapp-attribution.helper";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

/** Same first/last touch contract as GA4, but no GA client ID prerequisite. */
export function resolveWhatsappMetaSignals(value: unknown, referenceDate: Date) {
  const attribution = record(value);
  const fbp = normalizeMetaCookie(attribution.fbp, "fbp");
  let fbc = normalizeMetaCookie(attribution.fbc, "fbc");
  if (!fbc) {
    for (const visit of [record(attribution.last), record(attribution.first)]) {
      const ms = typeof visit.timestamp === "string" ? Date.parse(visit.timestamp) : NaN;
      const clickId = record(visit.params).fbclid;
      if (!Number.isFinite(ms) || ms > referenceDate.getTime() || ms < getAttributionCutoff(referenceDate).getTime()) continue;
      fbc = resolveMetaFbc(undefined, clickId, ms);
      if (fbc) break;
    }
  }
  return { fbp, fbc };
}

type AttributionOrder = { id: string; clientId: string; createdAt: Date };

/** Use the existing GA4 as-of-order cycle policy; never search older cycles for a match. */
export async function resolveWhatsappMetaAttribution(tx: Prisma.TransactionClient, order: AttributionOrder) {
  if (!order.clientId || !Number.isFinite(order.createdAt.getTime())) return null;
  const cycle = await tx.crmLeadCycle.findFirst({
    where: {
      OR: [{ clientId: order.clientId }, { clientId: null, lead: { clientId: order.clientId } }],
      openedAt: { gte: getAttributionCutoff(order.createdAt), lte: order.createdAt },
    },
    orderBy: [{ openedAt: "desc" }, { id: "desc" }],
    select: { id: true, whatsappClick: { select: { attribution: true, createdAt: true, orderId: true } } },
  });
  const click = cycle?.whatsappClick;
  if (!cycle || !click || click.createdAt > order.createdAt || click.createdAt < getAttributionCutoff(order.createdAt) || (click.orderId && click.orderId !== order.id)) return null;
  const signals = resolveWhatsappMetaSignals(click.attribution, click.createdAt);
  // Do not turn an unattributed CRM order into a Meta purchase via contact data alone.
  if (!signals.fbp && !signals.fbc) return null;
  return { cycleId: cycle.id, ...signals };
}
