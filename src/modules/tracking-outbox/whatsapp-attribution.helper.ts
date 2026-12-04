import type { Prisma } from "@prisma/client";

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

export function getAttributionCutoff(referenceDate: Date): Date {
  return new Date(referenceDate.getTime() - NINETY_DAYS_MS);
}

export function hasValidGAClientId(
  attribution: Prisma.JsonValue | null | undefined,
): boolean {
  if (
    !attribution ||
    typeof attribution !== "object" ||
    Array.isArray(attribution)
  ) {
    return false;
  }

  const clientId = attribution.ga_client_id;

  return typeof clientId === "string" && /^\d+\.\d+$/.test(clientId);
}

export async function resolveCrmWhatsappAttribution(
  tx: Prisma.TransactionClient,
  clientId: string | null | undefined,
  referenceDate: Date,
): Promise<{
  cycleId: string;
  attribution: Prisma.JsonValue | null;
} | null> {
  if (!clientId || !Number.isFinite(referenceDate.getTime())) {
    return null;
  }

  // Pilih siklus terakhir terlebih dahulu.
  // Jangan mencari siklus lama hanya karena
  // siklus terbaru tidak memiliki GA client ID.
  const cycle = await tx.crmLeadCycle.findFirst({
    where: {
      OR: [{ clientId }, { lead: { clientId } }],
      openedAt: {
        gte: getAttributionCutoff(referenceDate),
        lte: referenceDate,
      },
    },

    orderBy: [{ openedAt: "desc" }, { id: "desc" }],

    select: {
      id: true,

      whatsappClick: {
        select: {
          attribution: true,
          createdAt: true,
        },
      },
    },
  });

  if (!cycle) {
    return null;
  }

  const click = cycle.whatsappClick;

  if (
    !click ||
    click.createdAt.getTime() > referenceDate.getTime() ||
    !hasValidGAClientId(click.attribution)
  ) {
    return {
      cycleId: cycle.id,
      attribution: null,
    };
  }

  return {
    cycleId: cycle.id,
    attribution: click.attribution,
  };
}

export function isWithinGA4EventWindow(
  timestamp: Date,
  now: Date = new Date(),
): boolean {
  const ageMs = now.getTime() - timestamp.getTime();

  return (
    Number.isFinite(ageMs) && ageMs >= -60_000 && ageMs <= 72 * 60 * 60 * 1000
  );
}
