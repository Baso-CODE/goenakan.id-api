import "reflect-metadata";
import { CrmLeadService } from "./crmLead.service";

describe("CrmLeadService - processWebhookEvent", () => {
  let crmLeadService: CrmLeadService;
  let mockPrisma: any;

  beforeEach(() => {
    mockPrisma = {
      crmSetting: {
        findUnique: jest.fn().mockResolvedValue({
          id: "default",
          ignoreGroups: true,
          ignoreBroadcasts: true,
          blacklistedNumbers: "628999999999",
        }),
      },
      crmLead: {
        findUnique: jest.fn(),
        update: jest.fn(),
        upsert: jest.fn(),
      },
      crmCustomCode: {
        findUnique: jest.fn(),
      },
      whatsappClick: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      customerProfile: {
        findFirst: jest.fn(),
      },
    };

    crmLeadService = new CrmLeadService(mockPrisma);
  });

  it("harus mengabaikan payload kosong atau non-objek", async () => {
    const res = await crmLeadService.processWebhookEvent(null);
    expect(res.handled).toBe(false);
  });

  it("harus mengabaikan event selain pesan (misal session.status atau message.ack)", async () => {
    const res = await crmLeadService.processWebhookEvent({
      event: "session.status",
      session: "gi",
      payload: { status: "WORKING" },
    });
    expect(res.handled).toBe(false);
    expect(res.reason).toContain("diabaikan");
  });

  it("harus mengabaikan pesan grup WhatsApp jika ignoreGroups aktif", async () => {
    const res = await crmLeadService.processWebhookEvent({
      event: "message",
      session: "gi",
      payload: {
        from: "1203630248472910@g.us",
        body: "Halo grup",
      },
    });
    expect(res.handled).toBe(false);
    expect(res.reason).toContain("grup diabaikan");
  });

  it("harus mengabaikan nomor yang ada dalam blacklist", async () => {
    const res = await crmLeadService.processWebhookEvent({
      event: "message.any",
      payload: {
        from: "08999999999@c.us",
        body: "Pesan spam",
      },
    });
    expect(res.handled).toBe(false);
    expect(res.reason).toContain("blacklist");
  });

  it("harus memproses pesan masuk pelanggan (fromMe: false) dan membuat/mengupdate lead", async () => {
    const mockLead = {
      id: "lead-123",
      phoneNumber: "628123456789",
      lastMessage: "Halo saya mau pesan seragam [REF:IG-BIO]",
      status: "NEW",
    };

    mockPrisma.crmLead.findUnique.mockResolvedValue(null);
    mockPrisma.customerProfile.findFirst.mockResolvedValue(null);
    mockPrisma.crmCustomCode.findUnique.mockResolvedValue({
      id: "code-1",
      code: "IG-BIO",
      type: "CAMPAIGN",
    });
    mockPrisma.crmLead.upsert.mockResolvedValue(mockLead);

    const res = await crmLeadService.processWebhookEvent({
      event: "message",
      session: "gi",
      payload: {
        from: "0812-3456-789@c.us",
        body: "Halo saya mau pesan seragam [REF:IG-BIO]",
        fromMe: false,
        timestamp: 1732000000,
        _data: {
          notifyName: "Andi Saputra",
        },
      },
    });

    expect(res.handled).toBe(true);
    expect(res.lead).toBeDefined();
    expect(mockPrisma.crmLead.upsert).toHaveBeenCalled();
  });

  it("harus memproses pesan keluar dari CS (fromMe: true) jika lead sudah ada", async () => {
    mockPrisma.crmLead.findUnique.mockResolvedValue({
      id: "lead-123",
      phoneNumber: "628123456789",
      lastMessage: "Pesan lama",
      unreadCount: 2,
    });
    mockPrisma.crmLead.update.mockResolvedValue({
      id: "lead-123",
      phoneNumber: "628123456789",
      lastMessage: "Siap kak, segera kami buatkan penawarannya",
      unreadCount: 0,
    });

    const res = await crmLeadService.processWebhookEvent({
      event: "message",
      session: "gi",
      payload: {
        from: "628123456789@c.us",
        body: "Siap kak, segera kami buatkan penawarannya",
        fromMe: true,
        timestamp: 1732000100,
      },
    });

    expect(res.handled).toBe(true);
    expect(mockPrisma.crmLead.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lead-123" },
        data: expect.objectContaining({
          lastMessage: "Siap kak, segera kami buatkan penawarannya",
          unreadCount: 0,
        }),
      })
    );
  });

  it("harus mengklasifikasikan pesan secara otomatis ke label produk, sablon, dan intent", () => {
    const text = "Halo admin, mau tanya harga bikin kaos combed sablon dtf 100 pcs untuk event kantor deadline minggu depan";
    const labels = crmLeadService.classifyMessageContent(text, ["VIP"]);

    expect(labels).toContain("VIP");
    expect(labels).toContain("Kaos");
    expect(labels).toContain("Sablon");
    expect(labels).toContain("Tanya Harga");
    expect(labels).toContain("Urgent / Deadline");
    expect(labels).toContain("Partai Besar");
  });

  it("harus menggeser stage lead otomatis saat pesan masuk pelanggan (fromMe: false) cocok dengan keyword stage", async () => {
    mockPrisma.crmLeadStatusConfig = {
      findMany: jest.fn().mockResolvedValue([
        { id: "st-new", key: "NEW", label: "Lead Baru", orderIndex: 1, isDefault: true, keywords: [] },
        { id: "st-qt", key: "QUOTATION_SENT", label: "Quotation Terkirim", orderIndex: 3, keywords: ["penawaran"] },
      ]),
    };
    mockPrisma.crmLeadNote = { create: jest.fn().mockResolvedValue({}) };
    mockPrisma.user = { findFirst: jest.fn().mockResolvedValue({ id: "user-admin-1" }) };

    mockPrisma.crmLead.findUnique.mockResolvedValueOnce({ id: "lead-kw-1", unreadCount: 0 });
    mockPrisma.crmLead.upsert.mockResolvedValue({
      id: "lead-kw-1",
      phoneNumber: "628111222333",
      status: "NEW",
      assignedToUserId: null,
      clientId: null,
    });
    mockPrisma.crmLead.update.mockResolvedValue({
      id: "lead-kw-1",
      phoneNumber: "628111222333",
      status: "QUOTATION_SENT",
      assignedToUserId: null,
      clientId: null,
    });

    const res = await crmLeadService.processWebhookEvent({
      event: "message",
      payload: {
        from: "628111222333@c.us",
        body: "Halo kak, boleh minta penawaran harga 100 pcs?",
        fromMe: false,
        timestamp: 1732000200,
      },
    });

    expect(res.handled).toBe(true);
    expect(mockPrisma.crmLead.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lead-kw-1" },
        data: { status: "QUOTATION_SENT" },
      }),
    );
    expect(mockPrisma.crmLeadNote.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          leadId: "lead-kw-1",
          userId: "user-admin-1",
          content: '[Auto-Stage Keyword: "penawaran"] -> Quotation Terkirim',
        }),
      }),
    );
    expect(res.lead.status).toBe("QUOTATION_SENT");
  });

  it("tidak boleh menggeser stage dari pesan keluar CS (fromMe: true) meskipun mengandung keyword stage", async () => {
    mockPrisma.crmLeadStatusConfig = {
      findMany: jest.fn().mockResolvedValue([
        { id: "st-new", key: "NEW", label: "Lead Baru", orderIndex: 1, keywords: [] },
        { id: "st-qt", key: "QUOTATION_SENT", label: "Quotation Terkirim", orderIndex: 3, keywords: ["penawaran"] },
      ]),
    };

    mockPrisma.crmLead.findUnique.mockResolvedValueOnce({
      id: "lead-cs-1",
      phoneNumber: "628111222444",
      status: "NEW",
    });
    mockPrisma.crmLead.update.mockResolvedValue({
      id: "lead-cs-1",
      status: "NEW",
      lastMessage: "Penawaran akan segera kami kirim",
      unreadCount: 0,
    });

    const res = await crmLeadService.processWebhookEvent({
      event: "message.any",
      payload: {
        from: "628111222444@c.us",
        body: "Penawaran akan segera kami kirim",
        fromMe: true,
        timestamp: 1732000300,
      },
    });

    expect(res.handled).toBe(true);
    expect(mockPrisma.crmLeadStatusConfig.findMany).not.toHaveBeenCalled();
    expect(res.lead.status).toBe("NEW");
  });

  it("autoStageByKeywords hanya memindahkan stage maju dan melewati stage terkunci (WON)", async () => {
    mockPrisma.crmLeadStatusConfig = {
      findMany: jest.fn().mockResolvedValue([
        { id: "st-new", key: "NEW", label: "Lead Baru", orderIndex: 1, keywords: [] },
        { id: "st-fu", key: "IN_PROGRESS", label: "Follow Up", orderIndex: 2, keywords: ["harga"] },
        { id: "st-won", key: "WON", label: "Deal / SPK Terbit", orderIndex: 4, isWon: true, keywords: ["lunas"] },
      ]),
    };
    mockPrisma.crmLeadNote = { create: jest.fn().mockResolvedValue({}) };
    mockPrisma.crmLead.findMany = jest.fn().mockResolvedValue([
      {
        id: "lead-a",
        phoneNumber: "6281110001",
        status: "NEW",
        lastMessage: "Kak harga satuan berapa?",
        assignedToUserId: "cs-1",
      },
      {
        id: "lead-b",
        phoneNumber: "6281110002",
        status: "WON",
        lastMessage: "Harga revisinya gimana?",
        assignedToUserId: "cs-1",
      },
    ]);
    mockPrisma.crmLead.update.mockResolvedValue({ id: "lead-a", status: "IN_PROGRESS" });

    const summary = await crmLeadService.autoStageByKeywords("admin-1");

    expect(summary.total).toBe(2);
    expect(summary.updated).toBe(1);
    expect(summary.details).toEqual([
      {
        leadId: "lead-a",
        phoneNumber: "6281110001",
        fromStatus: "NEW",
        toStatus: "IN_PROGRESS",
        matchedKeyword: "harga",
      },
    ]);
    expect(mockPrisma.crmLead.update).toHaveBeenCalledTimes(1);
  });

  it("menangkap externalAdReply (CTWA Meta Ads) dan countryCode dari webhook masuk", async () => {
    mockPrisma.crmLead.findUnique.mockResolvedValueOnce(null);
    mockPrisma.crmLead.upsert.mockResolvedValue({
      id: "lead-ctwa-1",
      phoneNumber: "62812999888",
      status: "NEW",
      countryCode: "ID",
      channelGroup: "ADS",
      platform: "Meta Ads",
      ctwaClid: "ctwa-999",
    });

    const res = await crmLeadService.processWebhookEvent({
      event: "message",
      payload: {
        from: "62812999888@c.us",
        body: "Halo kak, saya lihat iklan IG",
        fromMe: false,
        timestamp: 1732000400,
        _data: {
          contextInfo: {
            externalAdReply: {
              ctwaClid: "ctwa-999",
              sourceId: "ad-55",
            },
          },
        },
      },
    });

    expect(res.handled).toBe(true);
    expect(mockPrisma.crmLead.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          countryCode: "ID",
          channelGroup: "ADS",
          platform: "Meta Ads",
          ctwaClid: "ctwa-999",
          ctwaSourceId: "ad-55",
        }),
      }),
    );
  });

  it("otomatis mengunci lead temperature menjadi HOT saat diberi label Minta Sampel", async () => {
    const mockTempSvc = {
      markHotAndLockByLeadId: jest.fn().mockResolvedValue(undefined),
    } as any;
    const svcWithTemp = new CrmLeadService(mockPrisma, undefined, mockTempSvc);

    mockPrisma.crmLead.findUnique.mockResolvedValueOnce({
      id: "lead-smp-1",
      phoneNumber: "62812111222",
      labels: "[]",
      customerProfile: null,
      client: null,
      assignedToUser: null,
      sourceCode: null,
      whatsappClick: null,
      notes: [],
    });
    mockPrisma.crmLead.update.mockResolvedValue({
      id: "lead-smp-1",
      labels: JSON.stringify(["Minta Sampel"]),
    });
    mockPrisma.crmLeadLabelConfig = {
      findFirst: jest.fn().mockResolvedValue({ id: "lbl-1", name: "Minta Sampel" }),
    };

    await svcWithTemp.updateLabels("lead-smp-1", ["Minta Sampel"]);

    expect(mockTempSvc.markHotAndLockByLeadId).toHaveBeenCalledWith("lead-smp-1");
  });
});
