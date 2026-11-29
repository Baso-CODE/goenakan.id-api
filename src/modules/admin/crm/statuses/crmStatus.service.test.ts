import "reflect-metadata";
import { CrmStatusService } from "./crmStatus.service";

describe("CrmStatusService keywords", () => {
  it("normalizes and persists keywords on createStatus and updateStatus", async () => {
    const mockPrisma: any = {
      crmLeadStatusConfig: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "st-1", key: "FOLLOW_UP", keywords: ["harga"] }),
        aggregate: jest.fn().mockResolvedValue({ _max: { orderIndex: 2 } }),
        create: jest.fn(async ({ data }) => ({
          id: "st-1",
          ...data,
          _count: { leads: 0 },
        })),
        update: jest.fn(async ({ data }) => ({
          id: "st-1",
          key: "FOLLOW_UP",
          label: "Follow Up",
          color: "#2563eb",
          orderIndex: 3,
          isDefault: false,
          isWon: false,
          isLost: false,
          keywords: data.keywords,
          _count: { leads: 0 },
        })),
      },
    };

    const service = new CrmStatusService(mockPrisma);

    const created = await service.createStatus({
      label: "Follow Up",
      keywords: ["  Minta Penawaran ", "minta penawaran", "HARGA", ""],
    });

    expect(mockPrisma.crmLeadStatusConfig.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          keywords: ["minta penawaran", "harga"],
        }),
      }),
    );
    expect(created.keywords).toEqual(["minta penawaran", "harga"]);

    const updated = await service.updateStatus("st-1", {
      keywords: [" Kirim Invoice ", "KIRIM INVOICE", "dp"],
    });

    expect(mockPrisma.crmLeadStatusConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          keywords: ["kirim invoice", "dp"],
        }),
      }),
    );
    expect(updated.keywords).toEqual(["kirim invoice", "dp"]);
  });

  it("normalizes keywords array in getStatuses", async () => {
    const mockPrisma: any = {
      crmLeadStatusConfig: {
        findMany: jest.fn().mockResolvedValue([
          { id: "s1", key: "NEW", label: "Lead Baru", keywords: null },
          { id: "s2", key: "QUOTATION_SENT", label: "Quotation", keywords: [" Penawaran ", "penawaran"] },
        ]),
      },
    };

    const service = new CrmStatusService(mockPrisma);
    const items = await service.getStatuses();

    expect(items[0].keywords).toEqual([]);
    expect(items[1].keywords).toEqual(["penawaran"]);
  });
});
