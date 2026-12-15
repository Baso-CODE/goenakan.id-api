import type { Prisma } from "@prisma/client";
import { isMetaCapiEnabled, shouldEnqueueMetaPurchase } from "./meta-capi-config";
import { buildMetaPurchase } from "./meta-purchase.helper";
import type { MetaPurchaseInput } from "./meta-purchase.helper";

export type MetaEnqueueResult = "disabled" | "test_skipped" | "invalid" | "queued" | "duplicate";
/** Call inside the existing paid-order transaction, independently of GA4. */
export async function enqueueMetaPurchase(tx: Prisma.TransactionClient, input: MetaPurchaseInput): Promise<MetaEnqueueResult> {
  if (!isMetaCapiEnabled()) return "disabled";
  if (typeof input.isTestTransaction !== "boolean") return "invalid";
  if (!shouldEnqueueMetaPurchase(input.isTestTransaction)) return "test_skipped";
  const payload = buildMetaPurchase(input);
  if (!payload) return "invalid";
  const inserted = await tx.trackingOutbox.createMany({
    data: [{
      eventKey: `${payload.event.event_id}:purchase:meta`,
      eventName: "purchase",
      destination: "META",
      payload: payload as unknown as Prisma.InputJsonValue,
      status: "PENDING", retryCount: 0, maxRetries: 5,
      nextRetryAt: new Date(),
    }],
    skipDuplicates: true,
  });
  return inserted.count === 1 ? "queued" : "duplicate";
}
