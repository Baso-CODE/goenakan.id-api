import "reflect-metadata";
import { CrmPipelineSyncService } from "./crmPipelineSync.service";

describe("CrmPipelineSyncService", () => {
  const baseStatuses = [
    { id: "s1", key: "NEW", label: "Lead Baru", orderIndex: 1, isDefault: true, isWon: false, isLost: false },
    { id: "s2", key: "QUOTATION_SENT", label: "Quotation Terkirim", orderIndex: 2, isDefault: false, isWon: false, isLost: false },
    { id: "s3", key: "WON", label: "Deal / SPK Terbit", orderIndex: 3, isDefault: false, isWon: true, isLost: false },
    { id: "s4", key: "IN_PRODUCTION", label: "Dalam Produksi", orderIndex: 4, isDefault: false, isWon: false, isLost: false },
    { id: "s5", key: "SHIPPED", label: "Dalam Pengiriman", orderIndex: 5, isDefault: false, isWon: false, isLost: false },
    { id: "s6", key: "LOST", label: "Batal / Lost", orderIndex: 6, isDefault: false, isWon: false, isLost: true },
    { id: "s7", key: "CLOSED", label: "Selesai", orderIndex: 7, isDefault: false, isWon: false, isLost: false },
  ];

  function createMockPrisma() {
    return {
      crmSetting: {
        findUnique: jest.fn().mockResolvedValue({
          id: "default",
          pipelineSyncEnabled: true,
          pipelineEventMap: null,
        }),
      },
      crmLeadStatusConfig: {
        findMany: jest.fn().mockResolvedValue(baseStatuses),
      },
      client: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      crmLead: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      crmLeadNote: {
        create: jest.fn().mockResolvedValue({}),
      },
      quotation: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      order: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: "admin-1" }),
      },
    };
  }

  it("harus mencocokkan lead via nomor HP PIC B2B, mengisi clientId, dan memindahkan ke QUOTATION_SENT", async () => {
    const prisma = createMockPrisma();
    prisma.client.findUnique.mockResolvedValue({
      id: "client-1",
      phoneNormalized: null,
      userId: null,
      b2b: { phone: "0215551234", pics: [{ phone: "081234567890" }] },
      b2c: null,
    });
    prisma.crmLead.findMany.mockResolvedValue([
      { id: "lead-1", phoneNumber: "6281234567890", clientId: null, status: "NEW", assignedToUserId: "cs-1" },
    ]);
    prisma.quotation.findMany.mockResolvedValue([
      { id: "q1", quotationNumber: "QN-001", status: "SENT", totalAmount: 5000000, updatedAt: new Date() },
    ]);

    const svc = new CrmPipelineSyncService(prisma as any);
    const res = await svc.syncByClientId("client-1", "Quotation QN-001 dikirim");

    expect(res).toEqual({ matched: 1, updated: 1 });
    expect(prisma.crmLead.update).toHaveBeenCalledWith({
      where: { id: "lead-1" },
      data: { clientId: "client-1", status: "QUOTATION_SENT" },
    });
    expect(prisma.crmLeadNote.create).toHaveBeenCalledTimes(1);
  });

  it("harus mempertahankan stage IN_PRODUCTION saat ada Order produksi aktif bersamaan dengan Quotation baru (concurrent)", async () => {
    const prisma = createMockPrisma();
    prisma.client.findUnique.mockResolvedValue({
      id: "client-1",
      phoneNormalized: "6281234567890",
      userId: null,
      b2b: null,
      b2c: { phone: "081234567890" },
    });
    prisma.crmLead.findMany.mockResolvedValue([
      { id: "lead-1", phoneNumber: "6281234567890", clientId: "client-1", status: "IN_PRODUCTION", assignedToUserId: "cs-1" },
    ]);
    prisma.quotation.findMany.mockResolvedValue([
      { id: "q2", quotationNumber: "QN-002", status: "SENT", totalAmount: 3000000, updatedAt: new Date() },
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: "ord-1",
        orderNumber: "SO-001",
        status: "PROCESSING",
        salesCategory: "SALES",
        totalAmount: 10000000,
        updatedAt: new Date(),
        invoices: [{ id: 1, status: "PAID" }],
        productionTrackers: [{ id: "pt-1", step: 1, status: "IN_PRODUCTION" }],
        shipments: [],
      },
    ]);

    const svc = new CrmPipelineSyncService(prisma as any);
    const res = await svc.syncByClientId("client-1", "Quotation QN-002 dikirim");

    expect(res).toEqual({ matched: 1, updated: 0 });
    expect(prisma.crmLead.update).not.toHaveBeenCalled();
    expect(prisma.crmLeadNote.create).not.toHaveBeenCalled();
  });

  it("harus membuka siklus baru dari CLOSED ke QUOTATION_SENT saat ada Quotation baru setelah order lama selesai", async () => {
    const prisma = createMockPrisma();
    prisma.client.findUnique.mockResolvedValue({
      id: "client-1",
      phoneNormalized: "6281234567890",
      userId: null,
      b2b: null,
      b2c: null,
    });
    prisma.crmLead.findMany.mockResolvedValue([
      { id: "lead-1", phoneNumber: "6281234567890", clientId: "client-1", status: "CLOSED", assignedToUserId: "cs-1" },
    ]);
    prisma.quotation.findMany.mockResolvedValue([
      { id: "q3", quotationNumber: "QN-003", status: "SENT", totalAmount: 2500000, updatedAt: new Date() },
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: "ord-old",
        orderNumber: "SO-OLD",
        status: "COMPLETED",
        salesCategory: "SALES",
        totalAmount: 8000000,
        updatedAt: new Date(Date.now() - 86400000),
        invoices: [{ id: 1, status: "PAID" }],
        productionTrackers: [{ id: "pt-old", step: 1, status: "COMPLETED" }],
        shipments: [{ id: "sh-old", type: "OUTBOUND", status: "ARRIVED" }],
      },
    ]);

    const svc = new CrmPipelineSyncService(prisma as any);
    const res = await svc.syncByClientId("client-1", "Quotation QN-003 dibuat");

    expect(res).toEqual({ matched: 1, updated: 1 });
    expect(prisma.crmLead.update).toHaveBeenCalledWith({
      where: { id: "lead-1" },
      data: { status: "QUOTATION_SENT" },
    });
  });

  it("harus melewati sinkronisasi bila pipelineSyncEnabled = false", async () => {
    const prisma = createMockPrisma();
    prisma.crmSetting.findUnique.mockResolvedValue({
      id: "default",
      pipelineSyncEnabled: false,
      pipelineEventMap: null,
    });

    const svc = new CrmPipelineSyncService(prisma as any);
    const res = await svc.syncByClientId("client-1", "Test");
    expect(res).toEqual({ matched: 0, updated: 0 });
    expect(prisma.client.findUnique).not.toHaveBeenCalled();
  });

  it("autoLinkUnlinkedLeads hanya menautkan kecocokan 1-to-1 yang valid dan melewati duplikat/dummy", async () => {
    const prisma = createMockPrisma();
    prisma.client.findMany = jest.fn().mockResolvedValue([
      {
        id: "client-1",
        custCode: "B00103",
        userId: null,
        phoneNormalized: null,
        b2b: { phone: "", pics: [{ phone: "+62 812-1714-3333" }] },
        b2c: null,
      },
      {
        id: "client-dummy",
        custCode: "C00107",
        userId: null,
        phoneNormalized: null,
        b2b: null,
        b2c: { phone: "080000000000" },
      },
      {
        id: "client-dup-a",
        custCode: "B00201",
        userId: null,
        phoneNormalized: "628111222333",
        b2b: null,
        b2c: null,
      },
      {
        id: "client-dup-b",
        custCode: "B00202",
        userId: null,
        phoneNormalized: "628111222333",
        b2b: null,
        b2c: null,
      },
    ]);
    prisma.crmLead.findMany.mockResolvedValue([
      {
        id: "lead-valid",
        phoneNumber: "6281217143333",
        status: "NEW",
        assignedToUserId: "cs-1",
        customerProfile: null,
      },
      {
        id: "lead-dummy",
        phoneNumber: "628000000000",
        status: "NEW",
        assignedToUserId: null,
        customerProfile: null,
      },
      {
        id: "lead-ambig",
        phoneNumber: "628111222333",
        status: "NEW",
        assignedToUserId: null,
        customerProfile: null,
      },
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: "ord-1",
        orderNumber: "GI-SO261100013",
        status: "PENDING",
        salesCategory: "SALES",
        totalAmount: 5385000,
        updatedAt: new Date(),
        invoices: [],
        productionTrackers: [],
        shipments: [],
      },
    ]);

    const svc = new CrmPipelineSyncService(prisma as any);
    const res = await svc.autoLinkUnlinkedLeads("admin-1");

    expect(res.scanned).toBe(3);
    expect(res.linked).toBe(1);
    expect(res.syncedStages).toBe(1);
    expect(res.skippedAmbiguous).toBe(1);
    expect(res.matches).toEqual([
      { leadId: "lead-valid", clientId: "client-1", custCode: "B00103" },
    ]);
  });
});
