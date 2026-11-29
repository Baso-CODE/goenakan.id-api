import { CrmLeadTemperature } from "@prisma/client";
import { injectable, singleton } from "tsyringe";
import { ApiError } from "../../../../utils/api-error";
import { PrismaService } from "../../../prisma/prisma.service";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@singleton()
@injectable()
export class LeadTemperatureService {
  constructor(private readonly prisma: PrismaService) {}

  async markHotAndLockByLeadId(leadId: string): Promise<void> {
    if (!this.prisma.crmLead) return;
    const lead = await this.prisma.crmLead.findUnique({
      where: { id: leadId },
      select: { id: true, activeCycleId: true },
    });
    if (!lead) return;

    const now = new Date();
    await this.prisma.crmLead.update({
      where: { id: lead.id },
      data: {
        temperature: CrmLeadTemperature.HOT,
        temperatureLocked: true,
        temperatureUpdatedAt: now,
      },
    });

    if (lead.activeCycleId && this.prisma.crmLeadCycle) {
      await this.prisma.crmLeadCycle
        .update({
          where: { id: lead.activeCycleId },
          data: {
            temperature: CrmLeadTemperature.HOT,
            temperatureLocked: true,
            temperatureUpdatedAt: now,
          },
        })
        .catch(() => {});
    }
  }

  async markHotAndLockByClientId(clientId: string): Promise<void> {
    if (!clientId || !this.prisma.crmLead?.findMany) return;
    const leads = await this.prisma.crmLead.findMany({
      where: { clientId },
      select: { id: true },
    });
    for (const lead of leads) {
      await this.markHotAndLockByLeadId(lead.id);
    }
  }

  async setManualTemperature(leadId: string, temperature: CrmLeadTemperature | null) {
    const lead = await this.prisma.crmLead.findUnique({
      where: { id: leadId },
      select: { id: true, activeCycleId: true, temperatureLocked: true },
    });
    if (!lead) {
      throw new ApiError("Lead tidak ditemukan", 404);
    }
    if (lead.temperatureLocked && temperature !== CrmLeadTemperature.HOT) {
      throw new ApiError(
        "Lead temperature dikunci otomatis pada HOT karena sudah memiliki Quotation atau label Minta Sampel.",
        400,
      );
    }

    const now = new Date();
    const updated = await this.prisma.crmLead.update({
      where: { id: leadId },
      data: {
        temperature,
        temperatureUpdatedAt: now,
      },
    });

    if (lead.activeCycleId && this.prisma.crmLeadCycle) {
      await this.prisma.crmLeadCycle
        .update({
          where: { id: lead.activeCycleId },
          data: { temperature, temperatureUpdatedAt: now },
        })
        .catch(() => {});
    }

    return updated;
  }

  async applyAutoColdRule(now: Date = new Date()): Promise<{ scanned: number; updated: number }> {
    if (!this.prisma.crmLeadCycle) return { scanned: 0, updated: 0 };
    const cutoff = new Date(now.getTime() - SEVEN_DAYS_MS);

    const candidates = await this.prisma.crmLeadCycle.findMany({
      where: {
        isClosed: false,
        temperatureLocked: false,
        NOT: { temperature: CrmLeadTemperature.COLD },
        OR: [
          { lastCustomerMessageAt: { lt: cutoff } },
          { lastCustomerMessageAt: null, openedAt: { lt: cutoff } },
        ],
      },
      select: { id: true, leadId: true, clientId: true, openedAt: true },
    });

    let updated = 0;
    for (const cycle of candidates) {
      if (cycle.clientId && this.prisma.quotation) {
        const hasQuotation = await this.prisma.quotation.findFirst({
          where: { clientId: cycle.clientId, createdAt: { gte: cycle.openedAt } },
          select: { id: true },
        });
        if (hasQuotation) continue;
      }

      await this.prisma.crmLeadCycle.update({
        where: { id: cycle.id },
        data: { temperature: CrmLeadTemperature.COLD, temperatureUpdatedAt: now },
      });
      await this.prisma.crmLead.updateMany({
        where: { id: cycle.leadId, activeCycleId: cycle.id },
        data: { temperature: CrmLeadTemperature.COLD, temperatureUpdatedAt: now },
      });
      updated++;
    }

    return { scanned: candidates.length, updated };
  }
}
