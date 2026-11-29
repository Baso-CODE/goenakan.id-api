import { CrmChannelGroup } from "@prisma/client";
import {
  AttributionRuleConfig,
  classifyLeadSource,
  LeadSourceClassificationResult,
} from "./leadSourceClassifier";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function shouldOpenNewCycle(
  activeCycle: { lastActivityAt: Date } | null | undefined,
  incomingAt: Date,
): boolean {
  if (!activeCycle) return true;
  return incomingAt.getTime() - activeCycle.lastActivityAt.getTime() > THIRTY_DAYS_MS;
}

export async function syncActiveCycleForIncomingMessage(
  prisma: any,
  params: {
    lead: {
      id: string;
      status: string;
      activeCycleId?: string | null;
      clientId?: string | null;
      customerProfileId?: string | null;
    };
    incomingAt: Date;
    whatsappClick?: { id: string; pagePath: string; attribution: any } | null;
    sourceCodeId?: string | null;
    ctwaClid?: string | null;
    ctwaSourceId?: string | null;
    hasPriorPaidOrder?: boolean;
    attributionRules?: AttributionRuleConfig[];
  },
): Promise<{
  cycleId: string;
  openedNewCycle: boolean;
  classification: LeadSourceClassificationResult;
}> {
  const classification = classifyLeadSource(
    {
      ctwaClid: params.ctwaClid,
      ctwaSourceId: params.ctwaSourceId,
      attribution: params.whatsappClick?.attribution,
      pagePath: params.whatsappClick?.pagePath,
      hasPriorPaidOrder: params.hasPriorPaidOrder,
    },
    params.attributionRules,
  );

  if (!prisma.crmLeadCycle) {
    return {
      cycleId: params.lead.activeCycleId || "",
      openedNewCycle: false,
      classification,
    };
  }

  const activeCycle = params.lead.activeCycleId
    ? await prisma.crmLeadCycle.findUnique({ where: { id: params.lead.activeCycleId } })
    : await prisma.crmLeadCycle.findFirst({
        where: { leadId: params.lead.id, isClosed: false },
        orderBy: { openedAt: "desc" },
      });

  if (shouldOpenNewCycle(activeCycle, params.incomingAt)) {
    if (activeCycle && !activeCycle.isClosed) {
      await prisma.crmLeadCycle.update({
        where: { id: activeCycle.id },
        data: {
          isClosed: true,
          closedAt: activeCycle.lastActivityAt,
          finalStatus: params.lead.status,
        },
      });
    }

    const created = await prisma.crmLeadCycle.create({
      data: {
        leadId: params.lead.id,
        whatsappClickId: params.whatsappClick?.id || null,
        sourceCodeId: params.sourceCodeId || null,
        clientId: params.lead.clientId || null,
        customerProfileId: params.lead.customerProfileId || null,
        activity: classification.activity,
        channelGroup: classification.channelGroup,
        platform: classification.platform,
        sourceBadgeLabel: classification.badgeLabel,
        sourceBadgeColor: classification.badgeColor,
        isAutoAttributed: classification.isAutoAttributed,
        utmCampaign: classification.utmCampaign,
        ctwaClid: params.ctwaClid || null,
        ctwaSourceId: params.ctwaSourceId || null,
        websitePagePath: classification.websitePagePath,
        openedAt: params.incomingAt,
        lastCustomerMessageAt: params.incomingAt,
        lastActivityAt: params.incomingAt,
        finalStatus: "NEW",
      },
    });

    await prisma.crmLead.update({
      where: { id: params.lead.id },
      data: {
        activeCycleId: created.id,
        activity: created.activity,
        channelGroup: created.channelGroup,
        platform: created.platform,
        sourceBadgeLabel: created.sourceBadgeLabel,
        sourceBadgeColor: created.sourceBadgeColor,
        isAutoAttributed: created.isAutoAttributed,
        utmCampaign: created.utmCampaign,
        ctwaClid: created.ctwaClid,
        ctwaSourceId: created.ctwaSourceId,
        temperature: null,
        temperatureLocked: false,
        lostReason: null,
        lostReasonNote: null,
        lastCustomerMessageAt: params.incomingAt,
      },
    });

    return { cycleId: created.id, openedNewCycle: true, classification };
  }

  const upgradeAttribution =
    activeCycle.channelGroup === CrmChannelGroup.NO_SOURCE &&
    classification.channelGroup !== CrmChannelGroup.NO_SOURCE;

  const updated = await prisma.crmLeadCycle.update({
    where: { id: activeCycle.id },
    data: {
      lastCustomerMessageAt: params.incomingAt,
      lastActivityAt: params.incomingAt,
      ...(params.lead.clientId && !activeCycle.clientId && { clientId: params.lead.clientId }),
      ...(params.lead.customerProfileId &&
        !activeCycle.customerProfileId && { customerProfileId: params.lead.customerProfileId }),
      ...(upgradeAttribution && {
        whatsappClickId: params.whatsappClick?.id || activeCycle.whatsappClickId,
        sourceCodeId: params.sourceCodeId || activeCycle.sourceCodeId,
        activity: classification.activity,
        channelGroup: classification.channelGroup,
        platform: classification.platform,
        sourceBadgeLabel: classification.badgeLabel,
        sourceBadgeColor: classification.badgeColor,
        isAutoAttributed: classification.isAutoAttributed,
        utmCampaign: classification.utmCampaign,
        ctwaClid: params.ctwaClid || activeCycle.ctwaClid,
        ctwaSourceId: params.ctwaSourceId || activeCycle.ctwaSourceId,
        websitePagePath: classification.websitePagePath || activeCycle.websitePagePath,
      }),
    },
  });

  await prisma.crmLead.update({
    where: { id: params.lead.id },
    data: {
      activeCycleId: updated.id,
      lastCustomerMessageAt: params.incomingAt,
      ...(upgradeAttribution && {
        activity: updated.activity,
        channelGroup: updated.channelGroup,
        platform: updated.platform,
        sourceBadgeLabel: updated.sourceBadgeLabel,
        sourceBadgeColor: updated.sourceBadgeColor,
        isAutoAttributed: updated.isAutoAttributed,
        utmCampaign: updated.utmCampaign,
        ctwaClid: updated.ctwaClid,
        ctwaSourceId: updated.ctwaSourceId,
      }),
    },
  });

  return { cycleId: updated.id, openedNewCycle: false, classification };
}
