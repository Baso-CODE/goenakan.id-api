import { injectable, singleton } from "tsyringe";
import { ApiError } from "../../../../utils/api-error";
import { PrismaService } from "../../../prisma/prisma.service";
import {
  AttributionRuleConfig,
  classifyLeadSource,
  DEFAULT_ATTRIBUTION_RULES,
} from "../helpers/leadSourceClassifier";
import { CreateCrmAttributionRuleDTO } from "./dto/createCrmAttributionRule.dto";
import { UpdateCrmAttributionRuleDTO } from "./dto/updateCrmAttributionRule.dto";

@singleton()
@injectable()
export class CrmAttributionRuleService {
  constructor(private readonly prisma: PrismaService) {}

  async getRules() {
    if (!this.prisma.crmAttributionRule) {
      return [];
    }

    let items = await this.prisma.crmAttributionRule.findMany({
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    });

    if (items.length === 0) {
      for (const def of DEFAULT_ATTRIBUTION_RULES) {
        await this.prisma.crmAttributionRule.create({
          data: {
            name: def.name,
            badgeLabel: def.badgeLabel,
            badgeColor: def.badgeColor,
            matchType: def.matchType,
            matchParam: def.matchParam || null,
            matchValue: def.matchValue || null,
            secondaryParam: def.secondaryParam || null,
            secondaryValue: def.secondaryValue || null,
            activity: def.activity,
            channelGroup: def.channelGroup,
            platform: def.platform,
            priority: def.priority,
            isActive: true,
            isSystem: true,
          },
        });
      }
      items = await this.prisma.crmAttributionRule.findMany({
        orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
      });
    }

    return items;
  }

  async getActiveRules(): Promise<AttributionRuleConfig[]> {
    const all = await this.getRules();
    return all.filter((r: any) => r.isActive);
  }

  async createRule(dto: CreateCrmAttributionRuleDTO) {
    const maxPriority = await this.prisma.crmAttributionRule.aggregate({
      _max: { priority: true },
    });
    const priority = dto.priority ?? (maxPriority._max.priority || 0) + 10;

    return this.prisma.crmAttributionRule.create({
      data: {
        name: dto.name.trim(),
        badgeLabel: dto.badgeLabel.trim(),
        badgeColor: dto.badgeColor?.trim() || "#2563eb",
        matchType: dto.matchType,
        matchParam: dto.matchParam?.trim() || null,
        matchValue: dto.matchValue?.trim() || null,
        secondaryParam: dto.secondaryParam?.trim() || null,
        secondaryValue: dto.secondaryValue?.trim() || null,
        activity: dto.activity || "ONLINE",
        channelGroup: dto.channelGroup,
        platform: dto.platform.trim(),
        priority,
        isActive: dto.isActive ?? true,
        isSystem: false,
      },
    });
  }

  async updateRule(id: string, dto: UpdateCrmAttributionRuleDTO) {
    const existing = await this.prisma.crmAttributionRule.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new ApiError("Aturan sumber & badge tidak ditemukan", 404);
    }

    return this.prisma.crmAttributionRule.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.badgeLabel !== undefined && { badgeLabel: dto.badgeLabel.trim() }),
        ...(dto.badgeColor !== undefined && { badgeColor: dto.badgeColor.trim() }),
        ...(dto.matchType !== undefined && { matchType: dto.matchType }),
        ...(dto.matchParam !== undefined && {
          matchParam: dto.matchParam ? dto.matchParam.trim() : null,
        }),
        ...(dto.matchValue !== undefined && {
          matchValue: dto.matchValue ? dto.matchValue.trim() : null,
        }),
        ...(dto.secondaryParam !== undefined && {
          secondaryParam: dto.secondaryParam ? dto.secondaryParam.trim() : null,
        }),
        ...(dto.secondaryValue !== undefined && {
          secondaryValue: dto.secondaryValue ? dto.secondaryValue.trim() : null,
        }),
        ...(dto.activity !== undefined && { activity: dto.activity }),
        ...(dto.channelGroup !== undefined && { channelGroup: dto.channelGroup }),
        ...(dto.platform !== undefined && { platform: dto.platform.trim() }),
        ...(dto.priority !== undefined && { priority: dto.priority }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
  }

  async deleteRule(id: string) {
    const existing = await this.prisma.crmAttributionRule.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new ApiError("Aturan sumber & badge tidak ditemukan", 404);
    }

    await this.prisma.crmAttributionRule.delete({ where: { id } });
    return { message: "Aturan berhasil dihapus", id };
  }

  async reapplyRulesToExistingLeads() {
    const rules = await this.getActiveRules();
    const leads = await this.prisma.crmLead.findMany({
      where: {
        OR: [
          { whatsappClickId: { not: null } },
          { ctwaClid: { not: null } },
          { ctwaSourceId: { not: null } },
        ],
      },
      include: {
        whatsappClick: { select: { pagePath: true, attribution: true } },
      },
    });

    let updated = 0;
    for (const lead of leads) {
      const classified = classifyLeadSource(
        {
          ctwaClid: lead.ctwaClid,
          ctwaSourceId: lead.ctwaSourceId,
          attribution: lead.whatsappClick?.attribution as any,
          pagePath: lead.whatsappClick?.pagePath,
        },
        rules,
      );

      if (!classified.isAutoAttributed) continue;

      await this.prisma.crmLead.update({
        where: { id: lead.id },
        data: {
          activity: classified.activity,
          channelGroup: classified.channelGroup,
          platform: classified.platform,
          sourceBadgeLabel: classified.badgeLabel,
          sourceBadgeColor: classified.badgeColor,
          utmCampaign: classified.utmCampaign,
          isAutoAttributed: true,
        },
      });

      if (lead.activeCycleId && this.prisma.crmLeadCycle) {
        await this.prisma.crmLeadCycle
          .update({
            where: { id: lead.activeCycleId },
            data: {
              activity: classified.activity,
              channelGroup: classified.channelGroup,
              platform: classified.platform,
              sourceBadgeLabel: classified.badgeLabel,
              sourceBadgeColor: classified.badgeColor,
              utmCampaign: classified.utmCampaign,
              isAutoAttributed: true,
            },
          })
          .catch(() => {});
      }

      updated++;
    }

    return { scanned: leads.length, updated };
  }
}
