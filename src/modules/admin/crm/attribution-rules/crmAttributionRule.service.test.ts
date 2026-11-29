import "reflect-metadata";
import { CrmActivityType, CrmAttributionMatchType, CrmChannelGroup } from "@prisma/client";
import { CrmAttributionRuleService } from "./crmAttributionRule.service";

describe("CrmAttributionRuleService", () => {
  it("re-applies updated custom badge rules to existing leads and active cycles", async () => {
    const prisma: any = {
      crmAttributionRule: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "r-fb",
            name: "FB Click ID",
            badgeLabel: "Facebook",
            badgeColor: "#1d4ed8",
            matchType: CrmAttributionMatchType.PARAM_EXISTS,
            matchParam: "fbclid",
            matchValue: null,
            secondaryParam: null,
            secondaryValue: null,
            activity: CrmActivityType.ONLINE,
            channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
            platform: "Facebook",
            priority: 60,
            isActive: true,
          },
        ]),
      },
      crmLead: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "lead-1",
            activeCycleId: "cyc-1",
            ctwaClid: null,
            ctwaSourceId: null,
            whatsappClick: {
              pagePath: "/products/mug",
              attribution: { last: { params: { fbclid: "fb-123" } } },
            },
          },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
      crmLeadCycle: {
        update: jest.fn().mockResolvedValue({}),
      },
    };

    const svc = new CrmAttributionRuleService(prisma);
    const res = await svc.reapplyRulesToExistingLeads();

    expect(res).toEqual({ scanned: 1, updated: 1 });
    expect(prisma.crmLead.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lead-1" },
        data: expect.objectContaining({
          platform: "Facebook",
          sourceBadgeLabel: "Facebook",
          sourceBadgeColor: "#1d4ed8",
        }),
      }),
    );
    expect(prisma.crmLeadCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cyc-1" },
        data: expect.objectContaining({
          sourceBadgeLabel: "Facebook",
        }),
      }),
    );
  });
});
