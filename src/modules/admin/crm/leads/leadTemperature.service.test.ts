import "reflect-metadata";
import { CrmLeadTemperature } from "@prisma/client";
import { LeadTemperatureService } from "../leads/leadTemperature.service";

describe("LeadTemperatureService", () => {
  it("locks lead as HOT when quotation created or Minta Sampel applied", async () => {
    const prisma: any = {
      crmLead: {
        findUnique: jest.fn().mockResolvedValue({ id: "lead-1", activeCycleId: "cyc-1" }),
        update: jest.fn().mockResolvedValue({
          id: "lead-1",
          temperature: CrmLeadTemperature.HOT,
          temperatureLocked: true,
        }),
      },
      crmLeadCycle: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const svc = new LeadTemperatureService(prisma);
    await svc.markHotAndLockByLeadId("lead-1");

    expect(prisma.crmLead.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lead-1" },
        data: expect.objectContaining({
          temperature: CrmLeadTemperature.HOT,
          temperatureLocked: true,
        }),
      }),
    );
    expect(prisma.crmLeadCycle.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cyc-1" },
        data: expect.objectContaining({
          temperature: CrmLeadTemperature.HOT,
          temperatureLocked: true,
        }),
      }),
    );
  });

  it("rejects manual downgrade when temperature is locked", async () => {
    const prisma: any = {
      crmLead: {
        findUnique: jest.fn().mockResolvedValue({
          id: "lead-1",
          temperature: CrmLeadTemperature.HOT,
          temperatureLocked: true,
        }),
      },
    };
    const svc = new LeadTemperatureService(prisma);
    await expect(
      svc.setManualTemperature("lead-1", CrmLeadTemperature.WARM),
    ).rejects.toThrow(/dikunci/i);
  });

  it("auto-marks unlocked 7+ day inactive cycles without quotation as COLD", async () => {
    const now = new Date("2026-11-27T12:00:00Z");
    const prisma: any = {
      crmLeadCycle: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cyc-old", leadId: "lead-old", clientId: "cli-1", openedAt: new Date("2026-11-01T00:00:00Z") },
          { id: "cyc-quoted", leadId: "lead-quoted", clientId: "cli-2", openedAt: new Date("2026-11-01T00:00:00Z") },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
      quotation: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "qt-1" }),
      },
      crmLead: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const svc = new LeadTemperatureService(prisma);
    const res = await svc.applyAutoColdRule(now);

    expect(res.updated).toBe(1);
    expect(prisma.crmLeadCycle.update).toHaveBeenCalledTimes(1);
    expect(prisma.crmLead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lead-old", activeCycleId: "cyc-old" },
        data: expect.objectContaining({ temperature: CrmLeadTemperature.COLD }),
      }),
    );
  });
});
