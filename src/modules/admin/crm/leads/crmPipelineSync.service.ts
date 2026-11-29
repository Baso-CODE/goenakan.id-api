import { injectable, singleton } from "tsyringe";
import { normalizeClientPhone } from "../../../../utils/client-identity";
import { PrismaService } from "../../../prisma/prisma.service";
import {
  normalizePipelineEventMap,
  PipelineEventKey,
  PipelineEventMap,
} from "./crmPipelineDefaults";

export interface ErpQuotationSummary {
  id: string;
  quotationNumber: string | null;
  status: string;
  totalAmount: number;
  updatedAt: Date;
}

export interface ErpOrderSummary {
  id: string;
  orderNumber: string | null;
  status: string;
  salesCategory: string;
  totalAmount: number;
  currentProductionStep: number | null;
  productionStatus: string | null;
  paidInvoicesCount: number;
  totalInvoicesCount: number;
  shipmentStatus: string | null;
  trackingNumber: string | null;
  updatedAt: Date;
}

export interface LeadErpSummary {
  activeQuotations: ErpQuotationSummary[];
  activeOrders: ErpOrderSummary[];
  totalOpenValue: number;
}

@singleton()
@injectable()
export class CrmPipelineSyncService {
  constructor(private readonly prisma: PrismaService) {}

  private async getSyncConfig(): Promise<{
    enabled: boolean;
    eventMap: PipelineEventMap;
    statusMap: Map<string, { key: string; label: string; orderIndex: number }>;
  }> {
    const setting = await this.prisma.crmSetting.findUnique({
      where: { id: "default" },
    });

    const enabled = setting?.pipelineSyncEnabled ?? true;
    const eventMap = normalizePipelineEventMap(setting?.pipelineEventMap);
    const statuses = await this.prisma.crmLeadStatusConfig.findMany({
      orderBy: { orderIndex: "asc" },
    });

    const statusMap = new Map<string, { key: string; label: string; orderIndex: number }>();
    for (const st of statuses) {
      statusMap.set(st.key, {
        key: st.key,
        label: st.label,
        orderIndex: st.orderIndex,
      });
    }

    return { enabled, eventMap, statusMap };
  }

  private async resolveMatchingLeads(clientId: string) {
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: {
        id: true,
        phoneNormalized: true,
        userId: true,
        b2b: {
          select: {
            phone: true,
            pics: { select: { phone: true } },
          },
        },
        b2c: {
          select: { phone: true },
        },
      },
    });

    if (!client) return [];

    const candidatePhones = new Set<string>();
    const pushPhone = (raw?: string | null) => {
      const normalized = normalizeClientPhone(raw);
      if (normalized) candidatePhones.add(normalized);
    };

    pushPhone(client.phoneNormalized);
    pushPhone(client.b2b?.phone);
    pushPhone(client.b2c?.phone);
    for (const pic of client.b2b?.pics || []) {
      pushPhone(pic.phone);
    }

    const orConditions: any[] = [{ clientId: client.id }];
    if (candidatePhones.size > 0) {
      orConditions.push({ phoneNumber: { in: Array.from(candidatePhones) } });
    }
    if (client.userId) {
      orConditions.push({ customerProfile: { userId: client.userId } });
    }

    return this.prisma.crmLead.findMany({
      where: { OR: orConditions },
      select: {
        id: true,
        phoneNumber: true,
        clientId: true,
        status: true,
        assignedToUserId: true,
      },
    });
  }

  private async evaluateClientEvent(clientId: string): Promise<PipelineEventKey | null> {
    const [quotations, orders] = await Promise.all([
      this.prisma.quotation.findMany({
        where: { clientId },
        select: {
          id: true,
          quotationNumber: true,
          status: true,
          totalAmount: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
        take: 20,
      }),
      this.prisma.order.findMany({
        where: { clientId },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          salesCategory: true,
          totalAmount: true,
          updatedAt: true,
          invoices: {
            select: { id: true, status: true },
          },
          productionTrackers: {
            select: { id: true, step: true, status: true },
          },
          shipments: {
            where: { type: "OUTBOUND" },
            select: { id: true, type: true, status: true },
          },
        },
        orderBy: { updatedAt: "desc" },
        take: 20,
      }),
    ]);

    const openOrders = orders.filter(
      (o) => o.status !== "COMPLETED" && o.status !== "CANCELLED",
    );

    if (openOrders.length > 0) {
      const hasDispatched = openOrders.some(
        (o) =>
          o.status === "SHIPPED" ||
          o.shipments.some(
            (s) => s.status === "DISPATCHED" || s.status === "IN_TRANSIT",
          ),
      );
      if (hasDispatched) return "SHIPMENT_DISPATCHED";

      const isCompletedProd = (o: (typeof openOrders)[number]) =>
        o.productionTrackers.length > 0 &&
        o.productionTrackers.every((t) => t.status === "COMPLETED");

      const hasInProduction = openOrders.some(
        (o) =>
          o.productionTrackers.some((t) => t.status === "IN_PRODUCTION") ||
          (o.status === "PROCESSING" && !isCompletedProd(o)),
      );
      if (hasInProduction) return "PRODUCTION_STARTED";

      const hasCompletedProduction = openOrders.some(isCompletedProd);
      if (hasCompletedProduction) return "PRODUCTION_COMPLETED";

      const hasPaidInvoice = openOrders.some((o) =>
        o.invoices.some((inv) => inv.status === "PAID"),
      );
      if (hasPaidInvoice) return "INVOICE_PAID";

      return "ORDER_CREATED";
    }

    const openQuotations = quotations.filter(
      (q) => q.status === "SENT" || q.status === "FOLLOW_UP" || q.status === "ACCEPTED",
    );
    if (openQuotations.length > 0) {
      if (openQuotations.some((q) => q.status === "ACCEPTED")) {
        return "QUOTATION_ACCEPTED";
      }
      return "QUOTATION_SENT";
    }

    // No open orders or open quotations: determine terminal status by most recent record
    const latestOrder = orders[0];
    const latestQuotation = quotations[0];

    const orderTime = latestOrder ? new Date(latestOrder.updatedAt).getTime() : 0;
    const quotationTime = latestQuotation
      ? new Date(latestQuotation.updatedAt).getTime()
      : 0;

    if (latestOrder && orderTime >= quotationTime) {
      if (latestOrder.status === "COMPLETED") {
        const hasArrived = latestOrder.shipments.some((s) => s.status === "ARRIVED");
        return hasArrived ? "SHIPMENT_ARRIVED" : "ORDER_COMPLETED";
      }
      if (latestOrder.status === "CANCELLED") {
        return "ORDER_CANCELLED";
      }
    }

    if (latestQuotation) {
      if (
        latestQuotation.status === "REJECTED" ||
        latestQuotation.status === "EXPIRED" ||
        latestQuotation.status === "CANCELLED"
      ) {
        return "QUOTATION_LOST";
      }
    }

    return null;
  }

  private async resolveAuditActorId(
    preferredUserId?: string,
    assignedUserId?: string | null,
  ): Promise<string | null> {
    if (preferredUserId) return preferredUserId;
    if (assignedUserId) return assignedUserId;
    const fallbackUser = await this.prisma.user.findFirst({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    return fallbackUser?.id ?? null;
  }

  private async applyUpdateToLead(
    lead: {
      id: string;
      clientId: string | null;
      status: string;
      assignedToUserId: string | null;
    },
    clientId: string,
    targetKey: string | null,
    statusMap: Map<string, { key: string; label: string; orderIndex: number }>,
    reasonLabel: string,
    actorUserId?: string,
  ): Promise<boolean> {
    const needsClientLink = lead.clientId !== clientId;
    const validTarget = targetKey && statusMap.has(targetKey) ? targetKey : null;
    const statusChanged = Boolean(validTarget && lead.status !== validTarget);

    if (!needsClientLink && !statusChanged) {
      return false;
    }

    const updateData: Record<string, any> = {};
    if (needsClientLink) updateData.clientId = clientId;
    if (statusChanged && validTarget) updateData.status = validTarget;

    await this.prisma.crmLead.update({
      where: { id: lead.id },
      data: updateData,
    });

    if (statusChanged && validTarget) {
      const targetMeta = statusMap.get(validTarget);
      const userId = await this.resolveAuditActorId(
        actorUserId,
        lead.assignedToUserId,
      );
      if (userId) {
        await this.prisma.crmLeadNote
          .create({
            data: {
              leadId: lead.id,
              userId,
              content: `[Auto-Sync] ${reasonLabel} -> ${targetMeta?.label || validTarget}`,
            },
          })
          .catch(() => {
            // Audit note must never break pipeline sync
          });
      }
    }

    return statusChanged;
  }

  async syncByClientId(
    clientId: string,
    reasonLabel: string,
    actorUserId?: string,
  ): Promise<{ matched: number; updated: number }> {
    if (!clientId) return { matched: 0, updated: 0 };

    const { enabled, eventMap, statusMap } = await this.getSyncConfig();
    if (!enabled) return { matched: 0, updated: 0 };

    const leads = await this.resolveMatchingLeads(clientId);
    if (leads.length === 0) return { matched: 0, updated: 0 };

    const eventKey = await this.evaluateClientEvent(clientId);
    const targetKey = eventKey ? eventMap[eventKey] ?? null : null;

    let updatedCount = 0;
    for (const lead of leads) {
      const changed = await this.applyUpdateToLead(
        lead,
        clientId,
        targetKey,
        statusMap,
        reasonLabel,
        actorUserId,
      );
      if (changed) updatedCount++;
    }

    return { matched: leads.length, updated: updatedCount };
  }

  async syncLeadById(
    leadId: string,
    actorUserId?: string,
  ): Promise<{ updated: boolean; status?: string; clientId?: string | null }> {
    const lead = await this.prisma.crmLead.findUnique({
      where: { id: leadId },
      select: {
        id: true,
        phoneNumber: true,
        clientId: true,
        status: true,
        assignedToUserId: true,
        customerProfile: {
          select: { userId: true },
        },
      },
    });

    if (!lead) return { updated: false };

    let resolvedClientId = lead.clientId;
    if (!resolvedClientId) {
      const normalized = normalizeClientPhone(lead.phoneNumber);
      const orConditions: any[] = [];
      if (normalized) {
        const tail4 = normalized.slice(-4);
        orConditions.push({ phoneNormalized: normalized });
        orConditions.push({ b2c: { phone: { contains: tail4 } } });
        orConditions.push({ b2b: { phone: { contains: tail4 } } });
        orConditions.push({
          b2b: { pics: { some: { phone: { contains: tail4 } } } },
        });
      }
      if (lead.customerProfile?.userId) {
        orConditions.push({ userId: lead.customerProfile.userId });
      }

      if (orConditions.length > 0) {
        const candidates = await this.prisma.client.findMany({
          where: { OR: orConditions },
          select: {
            id: true,
            phoneNormalized: true,
            userId: true,
            b2b: { select: { phone: true, pics: { select: { phone: true } } } },
            b2c: { select: { phone: true } },
          },
          take: 50,
        });

        const exactMatch = candidates.find((c) => {
          if (lead.customerProfile?.userId && c.userId === lead.customerProfile.userId) {
            return true;
          }
          if (!normalized) return false;
          const phones = [
            c.phoneNormalized,
            c.b2b?.phone,
            c.b2c?.phone,
            ...(c.b2b?.pics.map((p) => p.phone) || []),
          ];
          return phones.some((p) => normalizeClientPhone(p) === normalized);
        });

        if (exactMatch) {
          resolvedClientId = exactMatch.id;
        }
      }
    }

    if (!resolvedClientId) {
      return { updated: false, status: lead.status, clientId: null };
    }

    const { enabled, eventMap, statusMap } = await this.getSyncConfig();
    if (!enabled) {
      if (lead.clientId !== resolvedClientId) {
        await this.prisma.crmLead.update({
          where: { id: lead.id },
          data: { clientId: resolvedClientId },
        });
      }
      return { updated: false, status: lead.status, clientId: resolvedClientId };
    }

    const eventKey = await this.evaluateClientEvent(resolvedClientId);
    const targetKey = eventKey ? eventMap[eventKey] ?? null : null;

    const changed = await this.applyUpdateToLead(
      lead,
      resolvedClientId,
      targetKey,
      statusMap,
      "Sinkronisasi ERP Manual",
      actorUserId,
    );

    return {
      updated: changed,
      status: changed && targetKey && statusMap.has(targetKey) ? targetKey : lead.status,
      clientId: resolvedClientId,
    };
  }

  async getErpSummaryByClientIds(
    clientIds: string[],
  ): Promise<Map<string, LeadErpSummary>> {
    const result = new Map<string, LeadErpSummary>();
    const uniqueIds = Array.from(new Set(clientIds.filter(Boolean)));
    if (uniqueIds.length === 0) return result;

    const [quotations, orders] = await Promise.all([
      this.prisma.quotation.findMany({
        where: {
          clientId: { in: uniqueIds },
          status: { in: ["DRAFT", "SENT", "FOLLOW_UP", "ACCEPTED"] },
        },
        select: {
          id: true,
          clientId: true,
          quotationNumber: true,
          status: true,
          totalAmount: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
      }),
      this.prisma.order.findMany({
        where: {
          clientId: { in: uniqueIds },
          status: { not: "CANCELLED" },
        },
        select: {
          id: true,
          clientId: true,
          orderNumber: true,
          status: true,
          salesCategory: true,
          totalAmount: true,
          updatedAt: true,
          invoices: {
            select: { id: true, status: true },
          },
          productionTrackers: {
            select: { id: true, step: true, status: true },
            orderBy: { step: "desc" },
          },
          shipments: {
            where: { type: "OUTBOUND" },
            select: { id: true, status: true, trackingNumber: true },
            orderBy: { updatedAt: "desc" },
          },
        },
        orderBy: { updatedAt: "desc" },
      }),
    ]);

    for (const cid of uniqueIds) {
      const clientQuots = quotations
        .filter((q) => q.clientId === cid)
        .slice(0, 3)
        .map((q) => ({
          id: q.id,
          quotationNumber: q.quotationNumber,
          status: q.status,
          totalAmount: Number(q.totalAmount || 0),
          updatedAt: q.updatedAt,
        }));

      const clientOrdersRaw = orders.filter((o) => o.clientId === cid);
      const openOrders = clientOrdersRaw.filter((o) => o.status !== "COMPLETED");
      const displayOrders = (openOrders.length > 0 ? openOrders : clientOrdersRaw.slice(0, 1)).slice(
        0,
        3,
      );

      const activeOrders: ErpOrderSummary[] = displayOrders.map((o) => {
        const latestTracker = o.productionTrackers[0];
        const latestShipment = o.shipments[0];
        const paidCount = o.invoices.filter((inv) => inv.status === "PAID").length;
        return {
          id: o.id,
          orderNumber: o.orderNumber,
          status: o.status,
          salesCategory: o.salesCategory,
          totalAmount: Number(o.totalAmount || 0),
          currentProductionStep: latestTracker?.step ?? null,
          productionStatus: latestTracker?.status ?? null,
          paidInvoicesCount: paidCount,
          totalInvoicesCount: o.invoices.length,
          shipmentStatus: latestShipment?.status ?? null,
          trackingNumber: latestShipment?.trackingNumber ?? null,
          updatedAt: o.updatedAt,
        };
      });

      const unconvertedQuotsTotal = clientQuots
        .filter((q) => q.status === "SENT" || q.status === "FOLLOW_UP" || q.status === "DRAFT")
        .reduce((sum, q) => sum + q.totalAmount, 0);
      const openOrdersTotal = openOrders.reduce(
        (sum, o) => sum + Number(o.totalAmount || 0),
        0,
      );

      result.set(cid, {
        activeQuotations: clientQuots,
        activeOrders,
        totalOpenValue: openOrdersTotal + unconvertedQuotsTotal,
      });
    }

    return result;
  }

  private isValidBusinessPhone(normalized: string | null): normalized is string {
    if (!normalized) return false;
    if (/^0+$/.test(normalized) || /^620+$/.test(normalized)) return false;
    // Ignore obvious dummy patterns like 628000000000 or 080000000000
    if (/^(62)?80{6,}$/.test(normalized)) return false;
    return true;
  }

  /**
   * Safely auto-links unlinked CRM leads (clientId = null) to ERP Clients
   * strictly on unambiguous 1-to-1 normalized phone or userId matches.
   */
  async autoLinkUnlinkedLeads(actorUserId?: string): Promise<{
    scanned: number;
    linked: number;
    syncedStages: number;
    skippedAmbiguous: number;
    matches: Array<{ leadId: string; clientId: string; custCode: string }>;
  }> {
    const [unlinkedLeads, clients] = await Promise.all([
      this.prisma.crmLead.findMany({
        where: { clientId: null },
        select: {
          id: true,
          phoneNumber: true,
          status: true,
          assignedToUserId: true,
          customerProfile: { select: { userId: true } },
        },
      }),
      this.prisma.client.findMany({
        select: {
          id: true,
          custCode: true,
          userId: true,
          phoneNormalized: true,
          b2b: {
            select: {
              phone: true,
              pics: { select: { phone: true } },
            },
          },
          b2c: {
            select: { phone: true },
          },
        },
      }),
    ]);

    const phoneToClients = new Map<string, Set<string>>();
    const userIdToClients = new Map<string, Set<string>>();
    const clientCodeById = new Map<string, string>();

    const registerPhone = (raw: string | null | undefined, clientId: string) => {
      const normalized = normalizeClientPhone(raw);
      if (!this.isValidBusinessPhone(normalized)) return;
      if (!phoneToClients.has(normalized)) {
        phoneToClients.set(normalized, new Set());
      }
      phoneToClients.get(normalized)!.add(clientId);
    };

    for (const c of clients) {
      clientCodeById.set(c.id, c.custCode);
      if (c.userId) {
        if (!userIdToClients.has(c.userId)) {
          userIdToClients.set(c.userId, new Set());
        }
        userIdToClients.get(c.userId)!.add(c.id);
      }
      registerPhone(c.phoneNormalized, c.id);
      registerPhone(c.b2b?.phone, c.id);
      registerPhone(c.b2c?.phone, c.id);
      for (const pic of c.b2b?.pics || []) {
        registerPhone(pic.phone, c.id);
      }
    }

    const { enabled, eventMap, statusMap } = await this.getSyncConfig();

    let linked = 0;
    let syncedStages = 0;
    let skippedAmbiguous = 0;
    const matches: Array<{ leadId: string; clientId: string; custCode: string }> = [];

    for (const lead of unlinkedLeads) {
      const candidateClientIds = new Set<string>();
      const leadPhone = normalizeClientPhone(lead.phoneNumber);

      if (this.isValidBusinessPhone(leadPhone) && phoneToClients.has(leadPhone)) {
        for (const cid of phoneToClients.get(leadPhone)!) {
          candidateClientIds.add(cid);
        }
      }
      if (lead.customerProfile?.userId && userIdToClients.has(lead.customerProfile.userId)) {
        for (const cid of userIdToClients.get(lead.customerProfile.userId)!) {
          candidateClientIds.add(cid);
        }
      }

      if (candidateClientIds.size === 0) continue;
      if (candidateClientIds.size > 1) {
        skippedAmbiguous++;
        continue;
      }

      const [matchedClientId] = Array.from(candidateClientIds);
      let targetKey: string | null = null;
      if (enabled) {
        const eventKey = await this.evaluateClientEvent(matchedClientId);
        targetKey = eventKey ? eventMap[eventKey] ?? null : null;
      }

      const stageChanged = await this.applyUpdateToLead(
        {
          id: lead.id,
          clientId: null,
          status: lead.status,
          assignedToUserId: lead.assignedToUserId,
        },
        matchedClientId,
        targetKey,
        statusMap,
        "Auto-Link Client ERP",
        actorUserId,
      );

      linked++;
      if (stageChanged) syncedStages++;
      matches.push({
        leadId: lead.id,
        clientId: matchedClientId,
        custCode: clientCodeById.get(matchedClientId) || "",
      });
    }

    return {
      scanned: unlinkedLeads.length,
      linked,
      syncedStages,
      skippedAmbiguous,
      matches,
    };
  }
}
