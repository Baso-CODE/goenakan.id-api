import { Prisma } from "@prisma/client";
import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { CounterService } from "../../../utils/counter.service";
import { CloudinaryService } from "../../cloudinary/cloudinary.service";
import { PaginationService } from "../../pagination/pagination.service";
import { PrismaService } from "../../prisma/prisma.service";
import { buildQuotationTrackingEvent } from "../../tracking-outbox/quotation-tracking.helper";
import { CrmPipelineSyncService } from "../crm/leads/crmPipelineSync.service";
import { LeadTemperatureService } from "../crm/leads/leadTemperature.service";
import { resolveDocumentSigner } from "../document-signer/document-signer.helper";
import { validateOrderProductVariant } from "../order/order-variant.helper";
import { resolveInitialSalesOwner } from "../sales-ownership/sales-ownership.helper";
import { ChangeQuotationSignerDTO } from "./dto/changeQuotationSigner.dto";
import { CreateFollowUpDTO } from "./dto/follow-up.dto";
import { CreateQuotationDTO, UpdateQuotationDTO } from "./dto/quotation.dto";

@injectable()
export class QuotationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pagination: PaginationService,
    private readonly cloudinary: CloudinaryService,
    private readonly counterService: CounterService,
    private readonly crmPipelineSync?: CrmPipelineSyncService,
    private readonly leadTemperature?: LeadTemperatureService,
  ) {}

  // ====================================================================
  // HELPER: GENERATE QUOTATION NUMBER (Aman dari Race Condition)
  // Format Baru: GI-QNYYMMXXXJJ (Contoh: GI-QN260300101)
  // ====================================================================
  private async generateQuotationNumber(
    tx: any,
    custCode: string,
  ): Promise<string> {
    // 1. Dapatkan periode Tahun & Bulan (YYMM), contoh: "2603"
    const periodYYMM = this.counterService.getCurrentPeriodYYMM();

    // 2. Dapatkan XXX (3 digit urutan client berdasarkan custCode database)
    // Kita ekstrak angka dari custCode (misal: "C-005" atau "005" -> akan diambil "005")
    let clientSeq = "000";
    const numberMatch = custCode.match(/\d+/);
    if (numberMatch) {
      // Pastikan selalu 3 digit (tambah nol di depan jika kurang, potong jika lebih)
      clientSeq = numberMatch[0].padStart(3, "0").slice(-3);
    } else {
      // Fallback jika custCode klien kebetulan tidak mengandung angka sama sekali
      clientSeq = "999";
    }

    // 3. Dapatkan JJ (2 digit urutan Quotation per bulan)
    // Tipe counter "QN_2603" agar mereset dari 01 setiap bulan berganti
    const counterType = `QN_${periodYYMM}`;
    const quotationSeq = await this.counterService.getNextFormattedNumber(
      tx,
      counterType,
      periodYYMM,
      2, // padding 2 digit (JJ)
    );

    // 4. Gabungkan menjadi satu string
    return `GI-QN${periodYYMM}${clientSeq}${quotationSeq}`;
  }
  // Helper: Konversi Bulan ke Romawi
  private getRomanMonth(date: Date): string {
    const months = [
      "I",
      "II",
      "III",
      "IV",
      "V",
      "VI",
      "VII",
      "VIII",
      "IX",
      "X",
      "XI",
      "XII",
    ];
    return months[date.getMonth()];
  }

  private async recordQuotationMilestone(
    tx: Prisma.TransactionClient,
    quotationId: string,
    status: "SENT" | "ACCEPTED",
    recordedAt: Date = new Date(),
  ): Promise<void> {
    if (status === "SENT") {
      await tx.quotation.updateMany({
        where: {
          id: quotationId,
          firstSentAt: null,
        },
        data: {
          firstSentAt: recordedAt,
        },
      });

      return;
    }

    if (status === "ACCEPTED") {
      await tx.quotation.updateMany({
        where: {
          id: quotationId,
          firstAcceptedAt: null,
        },
        data: {
          firstAcceptedAt: recordedAt,
        },
      });
    }
  }

  // ==========================================
  // 1. GET ALL (PAGINATION & SEARCH)
  // ==========================================
  async getAllQuotations(query: {
    page?: number;
    take?: number;
    search?: string;
    status?: string;
  }) {
    const page = Number(query.page) || 1;
    const take = Number(query.take) || 10;
    const skip = (page - 1) * take;

    const where: Prisma.QuotationWhereInput = {};

    // Filter Status
    if (query.status && query.status !== "ALL") {
      where.status = query.status as any;
    }

    if (query.search) {
      where.OR = [
        { quotationNumber: { contains: query.search } },
        { client: { b2c: { name: { contains: query.search } } } },
        { client: { b2b: { companyName: { contains: query.search } } } },
      ];
    }

    const count = await this.prisma.quotation.count({ where });
    const data = await this.prisma.quotation.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      include: {
        // 1. Data Klien Utama
        client: {
          include: {
            b2c: { select: { name: true, prefix: true } },
            b2b: { select: { companyName: true } },
          },
        },
        // 2. PIC Klien (Khusus B2B)
        pic: {
          select: { name: true, phone: true },
        },
        // 3. Jejak Audit Pengguna Sistem
        user: {
          select: { name: true }, // Created By
        },
        updatedBy: {
          select: { name: true }, // Updated By
        },
        approvedBy: {
          select: { name: true }, // Approved By
        },
        // 4. Riwayat Tindak Lanjut
        followUps: {
          orderBy: { date: "asc" },
          take: 3,
          select: { name: true, date: true },
        },
        _count: {
          select: { followUps: true },
        },
      },
    });

    const meta = this.pagination.generateMeta({
      page: Number(query.page || 1),
      take: Number(query.take || 10),
      count,
    });

    return { data, meta };
  }

  // ==========================================
  // 2. GET BY ID (DETAIL)
  // ==========================================
  async getQuotationById(id: string) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id },
      include: {
        client: {
          include: {
            b2b: {
              include: { pics: true },
            },
            b2c: true,
          },
        },
        user: {
          select: { id: true, name: true, email: true },
        },
        items: {
          include: {
            tiers: true,
            variant: {
              select: {
                id: true,
                variantName: true,
                price: true,
              },
            },
          },
        },
        followUps: {
          orderBy: { date: "desc" },
        },
        notes: {
          include: {
            category: true,
          },
        },
      },
    });

    if (!quotation) throw new ApiError("Quotation not found", 404);

    // Mengambil status dari klien
    const clientStatus = quotation.client?.status || "OFFICIAL";

    let clientDetail = null;

    if (quotation.client) {
      if (quotation.client.type === "B2B" && quotation.client.b2b) {
        const b2b = quotation.client.b2b;
        clientDetail = {
          type: "B2B",
          status: clientStatus,
          id: quotation.client.id,
          custCode: quotation.client.custCode,
          name: b2b.companyName,
          email: b2b.email || "",
          phone: b2b.phone || "",
          address: b2b.fullAddress,
          city: b2b.city,
          picName: b2b.pics?.[0]?.name || "-",
        };
      } else if (quotation.client.type === "B2C" && quotation.client.b2c) {
        const b2c = quotation.client.b2c;
        clientDetail = {
          type: "B2C",
          status: clientStatus,
          id: quotation.client.id,
          custCode: quotation.client.custCode,
          name: b2c.name,
          email: "-",
          phone: b2c.phone || "",
          address: b2c.fullAddress,
          city: b2c.city,
          picName: b2c.name,
        };
      }
    }

    return {
      ...quotation,
      clientInfo: clientDetail,
      createdBy: quotation.user,
    };
  }

  // ==========================================
  // 3. CREATE QUOTATION (DIPERBAIKI)
  // ==========================================
  async createQuotation(
    data: CreateQuotationDTO,
    files: Express.Multer.File[],
    actorUserId: string,
  ) {
    if (!data.clientId) {
      throw new ApiError(
        "Client information is required. Please select a client.",
        400,
      );
    }

    const signer = await resolveDocumentSigner(
      this.prisma,
      actorUserId,
      data.signerUserId,
    );

    // A. CEK CLIENT SEBELUM TRANSAKSI MULAI (Agar bisa dapat custCode)
    const client = await this.prisma.client.findUnique({
      where: { id: data.clientId },
      select: { custCode: true },
    });

    if (!client) {
      throw new ApiError("Client not found in database.", 404);
    }

    // B. UPLOAD CLOUDINARY (Dilakukan di luar transaksi agar aman)
    const fileByItemIndex: Record<number, Express.Multer.File> = {};
    if (files && files.length > 0) {
      for (const file of files) {
        const match = file.fieldname.match(/^items\[(\d+)\]\[image\]$/);
        if (match) {
          fileByItemIndex[parseInt(match[1], 10)] = file;
        }
      }
    }

    const uploadedImages: Record<number, { url: string; publicId: string }> =
      {};
    for (const [idxStr, file] of Object.entries(fileByItemIndex)) {
      const idx = parseInt(idxStr, 10);
      try {
        const result = await this.cloudinary.upload(file, {
          folder: "quotation-items",
        });
        uploadedImages[idx] = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (err) {
        throw new ApiError(`Gagal upload image untuk item ke-${idx + 1}`, 500);
      }
    }

    // C. PERSIAPKAN DATA ITEMS & HITUNG TOTAL HARGA
    // SUPPORT PRODUK DATABASE DAN PRODUK MANUAL
    let subTotal = 0;

    const itemsToCreate: any[] = [];

    if (!data.items || data.items.length === 0) {
      throw new ApiError("Quotation harus memiliki minimal satu item.", 400);
    }

    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      const img = uploadedImages[i];

      if (item.imageUploadExpected && !img) {
        throw new ApiError(
          `Gambar item ke-${i + 1} tidak diterima server. Quotation tidak disimpan.`,
          400,
        );
      }

      // ==========================================
      // 1. VALIDASI QUANTITY DAN DISCOUNT
      // ==========================================

      const mainQty =
        item.quantity !== undefined && item.quantity !== null
          ? Number(item.quantity)
          : 1;

      const itemDiscount =
        item.discount !== undefined && item.discount !== null
          ? Number(item.discount)
          : 0;

      if (!Number.isInteger(mainQty) || mainQty <= 0) {
        throw new ApiError(
          `Quantity item ke-${i + 1} harus lebih dari 0.`,
          400,
        );
      }

      if (!Number.isFinite(itemDiscount) || itemDiscount < 0) {
        throw new ApiError(`Discount item ke-${i + 1} tidak valid.`, 400);
      }

      // ==========================================
      // 2. DETEKSI PRODUK DATABASE / MANUAL
      // ==========================================

      const productId =
        typeof item.productId === "string" && item.productId.trim() !== ""
          ? item.productId.trim()
          : null;

      let variantId =
        typeof item.variantId === "string" && item.variantId.trim() !== ""
          ? item.variantId.trim()
          : null;

      const isManualProduct = productId === null;

      let finalUnitPrice = 0;
      let finalProductName = "";

      // ==========================================
      // 3. PRODUK DATABASE
      // ==========================================

      if (!isManualProduct) {
        const productRecord = await this.prisma.product.findUnique({
          where: {
            id: productId,
          },
          select: {
            name: true,
            basePrice: true,

            attributeValues: {
              select: {
                attributeValueId: true,
                priceModifier: true,
                attributeValue: {
                  select: {
                    id: true,
                    attributeId: true,
                  },
                },
              },
            },

            productVariants: {
              select: {
                id: true,
                price: true,
                attributeValues: {
                  select: {
                    attributeValueId: true,
                  },
                },
              },
            },
          },
        });

        if (!productRecord) {
          throw new ApiError(
            `Produk dengan ID ${productId} tidak ditemukan.`,
            404,
          );
        }
        variantId =
          validateOrderProductVariant(
            productRecord,
            item.selectedAttributes,
            variantId,
            {
              requireComplete: true,
              allowMultipleExtras: true,
            },
          ) ?? null;
        finalProductName = item.productName?.trim() || productRecord.name;

        // Harga dasar produk

        variantId =
          validateOrderProductVariant(
            productRecord,
            item.selectedAttributes,
            variantId,
            {
              requireComplete: true,
              allowMultipleExtras: true,
            },
          ) ?? null;

        finalProductName = item.productName?.trim() || productRecord.name;

        // ==========================================
        // 1. RESOLVE VARIANT
        // ==========================================
        const matchedVariant = productRecord.productVariants.find(
          (variant) => variant.id === variantId,
        );

        const variantPrice = Number(matchedVariant?.price ?? 0);

        const hasVariantPrice =
          !!matchedVariant && Number.isFinite(variantPrice) && variantPrice > 0;

        // ==========================================
        // 2. USE VARIANT OR PRODUCT BASE PRICE
        // ==========================================
        finalUnitPrice = hasVariantPrice
          ? variantPrice
          : Number(productRecord.basePrice);

        // ==========================================
        // 3. SELECTED ATTRIBUTE VALUES
        // ==========================================
        const selectedValueIds = new Set(
          Object.values(item.selectedAttributes || {})
            .flat()
            .filter(Boolean),
        );

        const variantValueIds = new Set(
          matchedVariant?.attributeValues.map(
            (attribute) => attribute.attributeValueId,
          ) || [],
        );

        // ==========================================
        // 4. ADD MODIFIERS ONLY ONCE
        // ==========================================
        for (const attribute of productRecord.attributeValues) {
          if (!selectedValueIds.has(attribute.attributeValueId)) {
            continue;
          }

          // Modifier fisik sudah termasuk
          // dalam harga varian.
          if (
            hasVariantPrice &&
            variantValueIds.has(attribute.attributeValueId)
          ) {
            continue;
          }

          finalUnitPrice += Number(attribute.priceModifier || 0);
        }

        finalUnitPrice = Math.max(0, finalUnitPrice);

        // ======================================
        // ATTRIBUTE PRICE MODIFIER
        // ======================================

        if (
          item.selectedAttributes &&
          typeof item.selectedAttributes === "object"
        ) {
          const allSelectedValIds = Object.values(item.selectedAttributes)
            .flat()
            .filter(Boolean) as string[];

          if (allSelectedValIds.length > 0) {
            for (const attribute of productRecord.attributeValues) {
              if (allSelectedValIds.includes(attribute.attributeValueId)) {
                finalUnitPrice += Number(attribute.priceModifier || 0);
              }
            }
          }
        }

        // ======================================
        // VARIANT PRICE
        // ======================================

        if (variantId) {
          const variantRecord = await this.prisma.productVariant.findFirst({
            where: {
              id: variantId,
              productId,
            },
            select: {
              price: true,
            },
          });

          if (!variantRecord) {
            throw new ApiError(
              `Varian item ke-${i + 1} tidak ditemukan atau bukan milik produk tersebut.`,
              400,
            );
          }
        }
      }

      // ==========================================
      // 4. PRODUK MANUAL
      // ==========================================
      else {
        finalProductName =
          typeof item.productName === "string" ? item.productName.trim() : "";

        if (!finalProductName) {
          throw new ApiError(
            `Nama produk manual diperlukan untuk item ke-${i + 1}.`,
            400,
          );
        }

        if (variantId) {
          throw new ApiError(
            `Produk manual pada item ke-${i + 1} tidak boleh menggunakan variantId.`,
            400,
          );
        }

        // Harga manual dari input admin
        finalUnitPrice = Number(item.unitPrice ?? 0);
      }

      // ==========================================
      // 5. VALIDASI HARGA
      // ==========================================

      if (!Number.isFinite(finalUnitPrice) || finalUnitPrice < 0) {
        throw new ApiError(`Harga satuan item ke-${i + 1} tidak valid.`, 400);
      }

      // ==========================================
      // 6. HITUNG TOTAL ITEM
      // ==========================================

      const lineTotal = mainQty * finalUnitPrice - itemDiscount;

      subTotal += Math.max(0, lineTotal);

      // ==========================================
      // 7. SIAPKAN TIERS
      // ==========================================

      const tiersData = item.tiers && item.tiers.length > 0 ? item.tiers : [];

      const tiersToCreate = tiersData.map((tier: any, tierIndex: number) => {
        const minQuantity = Number(tier.minQuantity ?? 1);
        const maxQuantity =
          tier.maxQuantity !== undefined &&
          tier.maxQuantity !== null &&
          tier.maxQuantity !== ""
            ? Number(tier.maxQuantity)
            : null;

        const tierUnitPrice = Number(tier.unitPrice ?? 0);

        if (!Number.isInteger(minQuantity) || minQuantity <= 0) {
          throw new ApiError(
            `Minimum quantity tier ke-${tierIndex + 1} pada item ke-${i + 1} tidak valid.`,
            400,
          );
        }

        if (
          maxQuantity !== null &&
          (!Number.isInteger(maxQuantity) || maxQuantity < minQuantity)
        ) {
          throw new ApiError(
            `Maximum quantity tier ke-${tierIndex + 1} pada item ke-${i + 1} tidak valid.`,
            400,
          );
        }

        if (!Number.isFinite(tierUnitPrice) || tierUnitPrice < 0) {
          throw new ApiError(
            `Harga tier ke-${tierIndex + 1} pada item ke-${i + 1} tidak valid.`,
            400,
          );
        }

        return {
          minQuantity,
          maxQuantity,
          quantityLabel: tier.quantityLabel || "Pcs",
          unitPrice: tierUnitPrice,
          totalPrice: minQuantity * tierUnitPrice,
        };
      });

      // ==========================================
      // 8. SIMPAN DATA ITEM
      // ==========================================

      itemsToCreate.push({
        // Produk database memiliki ID.
        // Produk manual disimpan dengan null.
        productId,
        variantId: isManualProduct ? null : variantId,
        productName: finalProductName,
        description: item.description || null,
        quantity: mainQty,
        unitPrice: finalUnitPrice,
        selectedAttributes: item.selectedAttributes ?? Prisma.JsonNull,
        customization: item.customization ?? Prisma.JsonNull,
        discount: itemDiscount,
        remarks: item.remarks || null,
        imageUrl: img?.url ?? null,
        imagePublicId: img?.publicId ?? null,
        tiers: {
          create: tiersToCreate,
        },
      });
    }
    // D. BUKA TRANSAKSI UNTUK MENYIMPAN KE DATABASE
    const newQuotation = await this.prisma.$transaction(async (tx) => {
      const salesUserId = await resolveInitialSalesOwner(tx, actorUserId);
      const quotationNumber = await this.generateQuotationNumber(
        tx,
        client.custCode || "000",
      );
      const noteKeys = (data.notes ?? [])
        .filter((note) => note.templateId)
        .map((note) => `${note.categoryId}:${note.templateId}`);

      if (new Set(noteKeys).size !== noteKeys.length) {
        throw new ApiError(
          "Terdapat template notes yang dipilih dua kali",
          400,
        );
      }
      const quotation = await tx.quotation.create({
        data: {
          quotationNumber,
          date: data.date || new Date(),
          validUntil: data.validUntil,
          status: "DRAFT",
          userId: actorUserId,
          salesUserId,
          // Penandatangan + snapshot.
          signerUserId: signer.signerUserId,
          signerName: signer.signerName,
          signerSignatureUrl: signer.signerSignatureUrl,
          clientId: data.clientId,
          picId: (data as any).picId || null,
          currencyCode: data.currencyCode || "IDR",
          paymentTerms: data.paymentTerms || null,
          subTotal,
          totalAmount: subTotal,

          notes: data.notes?.length
            ? {
                create: data.notes.map((note) => ({
                  categoryId: note.categoryId,
                  templateId: note.templateId ?? null,
                  content: note.content,
                })),
              }
            : undefined,

          items: { create: itemsToCreate },
        },
        include: {
          items: {
            include: {
              tiers: true,
              variant: { select: { id: true, variantName: true, price: true } },
            },
          },
          notes: { include: { category: true } },
          client: { select: { id: true, custCode: true, type: true } },
          user: { select: { id: true, name: true, email: true } },
        },
      });

      return quotation;
    });

    if (newQuotation.clientId) {
      this.crmPipelineSync
        ?.syncByClientId(
          newQuotation.clientId,
          `Quotation ${newQuotation.quotationNumber || newQuotation.id} (${newQuotation.status})`,
          newQuotation.userId ?? undefined,
        )
        .catch((err) =>
          console.warn(
            "[CRM Pipeline Sync - createQuotation]",
            err?.message || err,
          ),
        );
      this.leadTemperature
        ?.markHotAndLockByClientId(newQuotation.clientId)
        .catch((err) =>
          console.warn("[CRM Temp HOT - createQuotation]", err?.message || err),
        );
    }

    return newQuotation;
  }

  // ==========================================
  // 4. UPDATE QUOTATION (DIPERBARUI)
  // ==========================================
  async updateQuotation(
    id: string,
    data: UpdateQuotationDTO,
    actorUserId: string,
    files: Express.Multer.File[] = [],
  ) {
    const existing = await this.prisma.quotation.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new ApiError("Quotation not found", 404);
    }

    if (data.signerUserId !== undefined) {
      throw new ApiError(
        "Gunakan fitur Ganti Penandatangan untuk mengubah signer Quotation.",
        400,
      );
    }

    const { items, notes, ...headerData } = data;

    if (items !== undefined && (!Array.isArray(items) || items.length === 0)) {
      throw new ApiError("Quotation harus memiliki minimal satu item.", 400);
    }

    // Simpan referensi gambar lama sebelum item quotation diganti.
    const previousItems = await this.prisma.quotationItem.findMany({
      where: { quotationId: id },
      select: {
        id: true,
        imageUrl: true,
        imagePublicId: true,
      },
    });

    const previousImages = new Map(
      previousItems.map((item) => [item.id, item]),
    );

    // Upload gambar baru ke Cloudinary.
    const uploadedImages: Record<number, { url: string; publicId: string }> =
      {};

    for (const file of files) {
      const match = file.fieldname.match(/^items\[(\d+)\]\[image\]$/);

      const index = match ? Number(match[1]) : -1;

      if (!items || index < 0 || index >= items.length) {
        throw new ApiError(
          `Field upload gambar tidak valid: ${file.fieldname}`,
          400,
        );
      }

      if (!file.mimetype.startsWith("image/") || file.size > 5 * 1024 * 1024) {
        throw new ApiError(
          `Gambar item ke-${index + 1} harus berupa gambar maksimal 5MB.`,
          400,
        );
      }

      try {
        const result = await this.cloudinary.upload(file, {
          folder: "quotation-items",
        });

        uploadedImages[index] = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (error) {
        console.error("Quotation image upload failed:", error);

        throw new ApiError(
          `Gagal upload gambar item ke-${index + 1} ke Cloudinary.`,
          500,
        );
      }
    }

    if (items) {
      for (const [index, item] of items.entries()) {
        if (item.imageUploadExpected && !uploadedImages[index]) {
          throw new ApiError(
            `Gambar item ke-${index + 1} tidak diterima server.`,
            400,
          );
        }
      }
    }

    const updatedQuotation = await this.prisma.$transaction(async (tx) => {
      let newSubTotal = existing.subTotal;
      let newTotalAmount = existing.totalAmount;

      if (items !== undefined) {
        const itemsToCreate: any[] = [];
        let calculatedSubTotal = 0;

        for (const [index, item] of items.entries()) {
          const itemNo = index + 1;
          const mainQty =
            item.quantity !== undefined && item.quantity !== null
              ? Number(item.quantity)
              : 1;
          const itemDiscount =
            item.discount !== undefined && item.discount !== null
              ? Number(item.discount)
              : 0;

          if (!Number.isInteger(mainQty) || mainQty <= 0) {
            throw new ApiError(
              `Quantity item ke-${itemNo} harus lebih dari 0.`,
              400,
            );
          }
          if (!Number.isFinite(itemDiscount) || itemDiscount < 0) {
            throw new ApiError(`Discount item ke-${itemNo} tidak valid.`, 400);
          }

          // Produk manual tidak mempunyai ID katalog.
          // DTO mengizinkan productId kosong atau null.
          const productId =
            typeof item.productId === "string" && item.productId.trim() !== ""
              ? item.productId.trim()
              : null;
          let variantId =
            typeof item.variantId === "string" && item.variantId.trim() !== ""
              ? item.variantId.trim()
              : null;
          const isManualProduct = productId === null;

          let finalUnitPrice = 0;
          let finalProductName = "";

          if (!isManualProduct) {
            // Produk katalog: harga dan modifikasi atribut dari DB,
            // konsisten dengan createQuotation().
            const productRecord = await tx.product.findUnique({
              where: { id: productId },
              select: {
                name: true,
                basePrice: true,

                attributeValues: {
                  select: {
                    attributeValueId: true,
                    priceModifier: true,
                    attributeValue: {
                      select: {
                        id: true,
                        attributeId: true,
                      },
                    },
                  },
                },

                productVariants: {
                  select: {
                    id: true,
                    price: true,
                    attributeValues: {
                      select: {
                        attributeValueId: true,
                      },
                    },
                  },
                },
              },
            });
            if (!productRecord) {
              throw new ApiError(
                `Produk dengan ID ${productId} tidak ditemukan.`,
                404,
              );
            }

            variantId =
              validateOrderProductVariant(
                productRecord,
                item.selectedAttributes,
                variantId,
                {
                  requireComplete: true,
                  allowMultipleExtras: true,
                },
              ) ?? null;
            finalProductName = item.productName?.trim() || productRecord.name;

            variantId =
              validateOrderProductVariant(
                productRecord,
                item.selectedAttributes,
                variantId,
                {
                  requireComplete: true,
                  allowMultipleExtras: true,
                },
              ) ?? null;

            finalProductName = item.productName?.trim() || productRecord.name;

            // ==========================================
            // 1. RESOLVE VARIANT
            // ==========================================
            const matchedVariant = productRecord.productVariants.find(
              (variant) => variant.id === variantId,
            );

            const variantPrice = Number(matchedVariant?.price ?? 0);

            const hasVariantPrice =
              !!matchedVariant &&
              Number.isFinite(variantPrice) &&
              variantPrice > 0;

            // ==========================================
            // 2. USE VARIANT OR PRODUCT BASE PRICE
            // ==========================================
            finalUnitPrice = hasVariantPrice
              ? variantPrice
              : Number(productRecord.basePrice);

            // ==========================================
            // 3. SELECTED ATTRIBUTE VALUES
            // ==========================================
            const selectedValueIds = new Set(
              Object.values(item.selectedAttributes || {})
                .flat()
                .filter(Boolean),
            );

            const variantValueIds = new Set(
              matchedVariant?.attributeValues.map(
                (attribute) => attribute.attributeValueId,
              ) || [],
            );

            // ==========================================
            // 4. ADD MODIFIERS ONLY ONCE
            // ==========================================
            for (const attribute of productRecord.attributeValues) {
              if (!selectedValueIds.has(attribute.attributeValueId)) {
                continue;
              }

              // Modifier fisik sudah termasuk
              // dalam harga varian.
              if (
                hasVariantPrice &&
                variantValueIds.has(attribute.attributeValueId)
              ) {
                continue;
              }

              finalUnitPrice += Number(attribute.priceModifier || 0);
            }

            finalUnitPrice = Math.max(0, finalUnitPrice);

            if (
              item.selectedAttributes &&
              typeof item.selectedAttributes === "object" &&
              !Array.isArray(item.selectedAttributes)
            ) {
              const selectedValueIds = Object.values(item.selectedAttributes)
                .flat()
                .filter(Boolean) as string[];

              for (const attribute of productRecord.attributeValues) {
                if (selectedValueIds.includes(attribute.attributeValueId)) {
                  finalUnitPrice += Number(attribute.priceModifier || 0);
                }
              }
            }

            if (variantId) {
              const variantRecord = await tx.productVariant.findFirst({
                where: { id: variantId, productId },
                select: { price: true },
              });
              if (!variantRecord) {
                throw new ApiError(
                  `Varian item ke-${itemNo} tidak ditemukan atau bukan milik produk tersebut.`,
                  400,
                );
              }
            }
          } else {
            // Produk manual: gunakan nama dan harga yang diisi Admin.
            finalProductName =
              typeof item.productName === "string"
                ? item.productName.trim()
                : "";
            if (!finalProductName) {
              throw new ApiError(
                `Nama produk manual diperlukan untuk item ke-${itemNo}.`,
                400,
              );
            }
            if (variantId) {
              throw new ApiError(
                `Produk manual item ke-${itemNo} tidak boleh menggunakan variantId.`,
                400,
              );
            }
            finalUnitPrice = Number(item.unitPrice ?? 0);
          }

          if (!Number.isFinite(finalUnitPrice) || finalUnitPrice < 0) {
            throw new ApiError(
              `Harga satuan item ke-${itemNo} tidak valid.`,
              400,
            );
          }

          const tiersToCreate = (item.tiers || []).map((tier, tierIndex) => {
            const minQuantity = Number(tier.minQuantity ?? 1);
            const maxQuantity =
              tier.maxQuantity !== undefined && tier.maxQuantity !== null
                ? Number(tier.maxQuantity)
                : null;
            const tierUnitPrice = Number(tier.unitPrice ?? 0);

            if (!Number.isInteger(minQuantity) || minQuantity <= 0) {
              throw new ApiError(
                `Minimum quantity tier ke-${tierIndex + 1} pada item ke-${itemNo} tidak valid.`,
                400,
              );
            }
            if (
              maxQuantity !== null &&
              (!Number.isInteger(maxQuantity) || maxQuantity < minQuantity)
            ) {
              throw new ApiError(
                `Maximum quantity tier ke-${tierIndex + 1} pada item ke-${itemNo} tidak valid.`,
                400,
              );
            }
            if (!Number.isFinite(tierUnitPrice) || tierUnitPrice < 0) {
              throw new ApiError(
                `Harga tier ke-${tierIndex + 1} pada item ke-${itemNo} tidak valid.`,
                400,
              );
            }
            return {
              minQuantity,
              maxQuantity,
              quantityLabel: tier.quantityLabel || "Pcs",
              unitPrice: tierUnitPrice,
              totalPrice: minQuantity * tierUnitPrice,
            };
          });

          // MANUAL_QUOTATION_TIER_PRICING_V1
          // Harga tier manual adalah sumber kebenaran saat Qty berada
          // dalam rentang yang ditawarkan. Produk katalog tidak diubah.
          if (isManualProduct) {
            const pricedTiers = tiersToCreate
              .filter((tier) => Number(tier.unitPrice) > 0)
              .sort((a, b) => a.minQuantity - b.minQuantity);

            if (pricedTiers.length > 0) {
              const matchedTier = pricedTiers.find(
                (tier) =>
                  mainQty >= tier.minQuantity &&
                  (tier.maxQuantity === null || mainQty <= tier.maxQuantity),
              );

              if (!matchedTier) {
                throw new ApiError(
                  `Item ke-${itemNo}: Quantity ${mainQty} di luar rentang harga tier. Minimum ${pricedTiers[0].minQuantity} pcs.`,
                  400,
                );
              }
              finalUnitPrice = Number(matchedTier.unitPrice);
            }
          }

          const lineTotal = mainQty * finalUnitPrice - itemDiscount;
          if (!Number.isFinite(lineTotal)) {
            throw new ApiError(`Subtotal item ke-${itemNo} tidak valid.`, 400);
          }
          calculatedSubTotal += Math.max(0, lineTotal);
          const previousImage = item.id
            ? previousImages.get(item.id)
            : undefined;

          const newImage = uploadedImages[index];
          itemsToCreate.push({
            quotationId: id,
            productId,
            variantId: isManualProduct ? null : variantId,
            productName: finalProductName,
            description: item.description || null,
            quantity: mainQty,
            unitPrice: finalUnitPrice,
            discount: itemDiscount,
            selectedAttributes: isManualProduct
              ? Prisma.JsonNull
              : (item.selectedAttributes ?? Prisma.JsonNull),
            customization: item.customization ?? Prisma.JsonNull,
            remarks: item.remarks || null,
            tiers: { create: tiersToCreate },

            imageUrl: newImage?.url ?? previousImage?.imageUrl ?? null,

            imagePublicId:
              newImage?.publicId ?? previousImage?.imagePublicId ?? null,
          });
        }

        // Validasi dulu seluruh item sebelum mengganti data lama.
        await tx.quotationItem.deleteMany({ where: { quotationId: id } });
        for (const itemData of itemsToCreate) {
          await tx.quotationItem.create({ data: itemData });
        }
        newSubTotal = new Prisma.Decimal(calculatedSubTotal);
        newTotalAmount = newSubTotal;
      }

      if (notes !== undefined) {
        const noteKeys = notes
          .filter((note) => note.templateId)
          .map((note) => `${note.categoryId}:${note.templateId}`);

        if (new Set(noteKeys).size !== noteKeys.length) {
          throw new ApiError("Terdapat template notes yang duplikat", 400);
        }

        await tx.quotationNote.deleteMany({ where: { quotationId: id } });
        if (notes.length > 0) {
          await tx.quotationNote.createMany({
            data: notes.map((note) => ({
              quotationId: id,
              categoryId: note.categoryId,
              templateId: note.templateId ?? null,
              content: note.content,
            })),
          });
        }
      }

      const updatePayload: Prisma.QuotationUncheckedUpdateInput = {
        ...(headerData.date && { date: new Date(headerData.date) }),
        ...(headerData.validUntil !== undefined && {
          validUntil: headerData.validUntil
            ? new Date(headerData.validUntil)
            : null,
        }),
        ...(headerData.status && { status: headerData.status as any }),
        ...((headerData as any).updatedById && {
          updatedById: (headerData as any).updatedById,
        }),

        ...(headerData.clientId !== undefined && {
          clientId: headerData.clientId || null,
        }),
        ...(headerData.picId !== undefined && {
          picId: headerData.picId || null,
        }),
        ...(headerData.currencyCode !== undefined && {
          currencyCode: headerData.currencyCode,
        }),
        ...(headerData.paymentTerms !== undefined && {
          paymentTerms: headerData.paymentTerms || null,
        }),

        subTotal: newSubTotal,
        totalAmount: newTotalAmount,
        updatedById: actorUserId,
      };

      const currentQuotation = await tx.quotation.findUniqueOrThrow({
        where: { id },
        select: {
          status: true,
        },
      });

      const updatedQuotation = await tx.quotation.update({
        where: { id },
        data: updatePayload,
      });

      // ==========================================
      // RECORD QUOTATION STATUS TRANSITION
      // ==========================================
      if (currentQuotation.status !== updatedQuotation.status) {
        if (
          updatedQuotation.status === "SENT" ||
          updatedQuotation.status === "ACCEPTED"
        ) {
          await this.recordQuotationMilestone(tx, id, updatedQuotation.status);

          // Pertahankan GA4 tracking yang sudah ada.
          await this.enqueueQuotationTracking(tx, id, updatedQuotation.status);

          return tx.quotation.findUniqueOrThrow({
            where: { id },
          });
        }
      }

      return updatedQuotation;
    });

    if (updatedQuotation.clientId) {
      this.crmPipelineSync
        ?.syncByClientId(
          updatedQuotation.clientId,
          `Quotation ${updatedQuotation.quotationNumber || updatedQuotation.id} -> ${updatedQuotation.status}`,
          updatedQuotation.updatedById ?? updatedQuotation.userId ?? undefined,
        )
        .catch((err) =>
          console.warn(
            "[CRM Pipeline Sync - updateQuotation]",
            err?.message || err,
          ),
        );
      this.leadTemperature
        ?.markHotAndLockByClientId(updatedQuotation.clientId)
        .catch((err) =>
          console.warn("[CRM Temp HOT - updateQuotation]", err?.message || err),
        );
    }

    return updatedQuotation;
  }

  // ==========================================
  // 5. DELETE QUOTATION
  // ==========================================
  async deleteQuotation(id: string) {
    const existing = await this.prisma.quotation.findUnique({ where: { id } });
    if (!existing) throw new ApiError("Quotation not found", 404);

    // Items dan FollowUps akan terhapus otomatis karena onDelete: Cascade di schema
    return await this.prisma.quotation.delete({ where: { id } });
  }

  // Tambah Follow Up Baru
  async addFollowUp(quotationId: string, data: CreateFollowUpDTO) {
    let clientIdForSync: string | null = null;
    let quotationNumberForSync: string | null = null;

    const followUp = await this.prisma.$transaction(async (tx) => {
      const quotation = await tx.quotation.findUnique({
        where: { id: quotationId },
        select: {
          id: true,
          status: true,
          clientId: true,
          quotationNumber: true,
        },
      });

      if (!quotation) {
        throw new ApiError("Quotation not found", 404);
      }

      clientIdForSync = quotation.clientId;
      quotationNumberForSync = quotation.quotationNumber;

      // 1. Simpan follow-up
      const createdFollowUp = await tx.quotationFollowUp.create({
        data: {
          quotationId,
          name: data.name,
          date: data.date || new Date(),
          method: data.method,
          notes: data.notes,
          nextAction: data.nextAction,
        },
      });

      const actionName = data.name.toLowerCase();

      // 2. Otomatis ACCEPTED ketika convert
      if (actionName.includes("convert")) {
        const updated = await tx.quotation.updateMany({
          where: {
            id: quotationId,
            status: { not: "ACCEPTED" },
          },
          data: {
            status: "ACCEPTED",
          },
        });

        // Tracking hanya jika transisi berhasil
        if (updated.count === 1) {
          await this.recordQuotationMilestone(tx, quotationId, "ACCEPTED");

          await this.enqueueQuotationTracking(tx, quotationId, "ACCEPTED");
        }
      } else if (quotation.status === "DRAFT" || quotation.status === "SENT") {
        await tx.quotation.updateMany({
          where: {
            id: quotationId,
            status: { in: ["DRAFT", "SENT"] },
          },
          data: {
            status: "FOLLOW_UP",
          },
        });
      }

      return createdFollowUp;
    });

    if (clientIdForSync) {
      this.crmPipelineSync
        ?.syncByClientId(
          clientIdForSync,
          `Follow-Up Quotation ${quotationNumberForSync || quotationId} (${data.name})`,
        )
        .catch((err) =>
          console.warn(
            "[CRM Pipeline Sync - addFollowUp]",
            err?.message || err,
          ),
        );
    }

    return followUp;
  }

  // Get History Follow Up
  async getFollowUps(quotationId: string) {
    return await this.prisma.quotationFollowUp.findMany({
      where: { quotationId },
      orderBy: { date: "desc" },
    });
  }

  // ==========================================
  // GET ALL FOLLOW UPS (GLOBAL WITH PAGINATION & SEARCH)
  // ==========================================
  async getAllFollowUps(query: {
    page?: number;
    take?: number;
    search?: string;
  }) {
    const page = Number(query.page) || 1;
    const take = Number(query.take) || 10;
    const skip = (page - 1) * take;

    const where: Prisma.QuotationFollowUpWhereInput = {};

    // Filter Pencarian (Search)
    if (query.search) {
      where.OR = [
        { name: { contains: query.search } },
        { notes: { contains: query.search } },
        { quotation: { quotationNumber: { contains: query.search } } },
      ];
    }

    // Hitung total data untuk meta paginasi
    const count = await this.prisma.quotationFollowUp.count({ where });

    // Ambil data beserta relasinya
    const data = await this.prisma.quotationFollowUp.findMany({
      where,
      skip,
      take,
      orderBy: { date: "desc" },
      include: {
        quotation: {
          select: {
            id: true,
            quotationNumber: true,
            client: {
              include: {
                b2b: true,
                b2c: true,
              },
            },
          },
        },
      },
    });

    const meta = this.pagination.generateMeta({
      page: Number(query.page || 1),
      take: Number(query.take || 10),
      count,
    });

    return { data, meta };
  }

  async getQuotationByIdForPrint(id: string) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id },
      include: {
        client: {
          include: {
            b2b: { include: { department: true } },
            b2c: true,
          },
        },
        pic: {
          select: {
            id: true,
            name: true,
            prefix: true,
            phone: true,
            email: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        signer: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        items: {
          include: {
            tiers: true,
            variant: {
              select: {
                id: true,
                variantName: true,
                images: {
                  select: {
                    url: true,
                    isFeatured: true,
                  },
                  orderBy: {
                    isFeatured: "desc",
                  },
                  take: 1,
                },
                priceTiers: {
                  select: {
                    id: true,
                    minQuantity: true,
                    maxQuantity: true,
                    price: true,
                  },
                  orderBy: { minQuantity: "asc" },
                },
              },
            },
            product: {
              select: {
                sku: true,
                name: true,
                slug: true,
                basePrice: true,
                description: true,
                priceTiers: {
                  select: {
                    id: true,
                    minQuantity: true,
                    maxQuantity: true,
                    price: true,
                  },
                  orderBy: { minQuantity: "asc" },
                },
                images: {
                  select: {
                    url: true,
                    isFeatured: true,
                    sortOrder: true,
                  },
                  orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
                  take: 1,
                },
                attributeValues: {
                  include: {
                    attribute: true,
                    attributeValue: true,
                  },
                },
              },
            },
          },
        },
        notes: {
          include: { category: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!quotation) throw new ApiError("Quotation not found", 404);
    type PrintableTier = {
      id?: string;
      minQuantity: number;
      maxQuantity: number | null;
      unitPrice: number;
    };

    const normalizePriceTiers = (tiers: PrintableTier[]) => {
      const sorted = [...tiers].sort((a, b) => a.minQuantity - b.minQuantity);

      return sorted.map((tier, index) => {
        const nextTier = sorted[index + 1];

        const maxQuantity =
          tier.maxQuantity ?? (nextTier ? nextTier.minQuantity - 1 : null);

        if (
          tier.minQuantity < 1 ||
          (maxQuantity !== null && maxQuantity < tier.minQuantity) ||
          (nextTier &&
            maxQuantity !== null &&
            maxQuantity >= nextTier.minQuantity)
        ) {
          throw new ApiError("Invalid or overlapping price tier range", 400);
        }

        return {
          ...tier,
          maxQuantity,
          quantityRange:
            maxQuantity === null
              ? `${tier.minQuantity}+ unit`
              : `${tier.minQuantity}-${maxQuantity} unit`,
        };
      });
    };

    const normalizedItems = quotation.items.map((item) => {
      const variantImage = item.variant?.images?.[0]?.url;
      const productImage = item.product?.images?.[0]?.url;
      const manualImage = item.imageUrl;

      const imageUrl =
        variantImage?.trim() ||
        productImage?.trim() ||
        manualImage?.trim() ||
        null;

      const productSlug = item.product?.slug?.trim() || null;

      const productUrl = productSlug
        ? `https://goenakan.id/en/products/${encodeURIComponent(productSlug)}`
        : null;

      const finalDescription =
        item.description || item.product?.description || null;

      // 1. Ambil data atribut mentah
      let rawAttrs: any = {};
      if (item.selectedAttributes) {
        try {
          rawAttrs =
            typeof item.selectedAttributes === "string"
              ? JSON.parse(item.selectedAttributes)
              : item.selectedAttributes;
        } catch (error) {}
      }

      let readableCustomization: any = null;
      if (item.customization) {
        try {
          readableCustomization =
            typeof item.customization === "string"
              ? JSON.parse(item.customization)
              : item.customization;
        } catch {
          readableCustomization = item.customization;
        }
      }

      //  KUNCI PERBAIKAN LOGIKA: Filter atribut yang benar-benar ada isinya
      const validAttrKeys = Object.keys(rawAttrs || {}).filter((key) => {
        const val = rawAttrs[key];
        if (Array.isArray(val)) return val.length > 0; // Abaikan array kosong []
        return val !== null && val !== undefined && val !== ""; // Abaikan null/string kosong
      });

      // Jika validAttrKeys.length > 0, berarti ada atribut yang dipilih
      const hasAnySelection = validAttrKeys.length > 0;
      const isPriceStartFrom = !hasAnySelection; // Start From HANYA true jika tidak ada pilihan

      let availableAttributes: any[] = [];
      if (item.product && (item.product as any).attributeValues) {
        const attrMap = new Map();

        (item.product as any).attributeValues.forEach((pav: any) => {
          if (!pav.attribute || !pav.attributeValue) return;

          const attrId = pav.attribute.id;
          const valId = pav.attributeValue.id;

          let shouldInclude = false;

          //  LOGIKA BERCABANG TEGAS
          if (hasAnySelection) {
            // KONDISI 1: Ada atribut yang dipilih -> HANYA masukkan yang cocok
            if (validAttrKeys.includes(attrId)) {
              const userSelectedVals = Array.isArray(rawAttrs[attrId])
                ? rawAttrs[attrId].map(String)
                : [String(rawAttrs[attrId])];

              if (userSelectedVals.includes(String(valId))) {
                shouldInclude = true;
              }
            }
          } else {
            // KONDISI 2: Tidak ada yang dipilih sama sekali -> Masukkan SEMUA
            shouldInclude = true;
          }

          // Proses memasukkan data yang lolos seleksi
          if (shouldInclude) {
            if (!attrMap.has(attrId)) {
              attrMap.set(attrId, {
                attributeId: attrId,
                attributeName: pav.attribute.name,
                hasSelection: hasAnySelection, // Jika ada seleksi, tandai true untuk frontend
                values: [],
              });
            }

            // Membersihkan link https
            let rawValue = pav.attributeValue.value;
            let cleanValue = rawValue;
            if (typeof rawValue === "string" && rawValue.includes("|")) {
              cleanValue = rawValue.split("|")[0].trim();
            }

            attrMap.get(attrId).values.push({
              valueId: valId,
              value: cleanValue,
              priceModifier: Number(pav.priceModifier || 0),
            });
          }
        });

        availableAttributes = Array.from(attrMap.values());
      }

      const quotationTiers = (item.tiers ?? []).map((tier) => ({
        id: tier.id,
        minQuantity: tier.minQuantity,
        maxQuantity: tier.maxQuantity,
        unitPrice: Number(tier.unitPrice),
      }));

      const variantTiers = (item.variant?.priceTiers ?? []).map((tier) => ({
        id: tier.id,
        minQuantity: tier.minQuantity,
        maxQuantity: tier.maxQuantity,
        unitPrice: Number(tier.price),
      }));

      const productTiers = (item.product?.priceTiers ?? []).map((tier) => ({
        id: tier.id,
        minQuantity: tier.minQuantity,
        maxQuantity: tier.maxQuantity,
        unitPrice: Number(tier.price),
      }));

      const selectedTiers =
        quotationTiers.length > 0
          ? quotationTiers
          : variantTiers.length > 0
            ? variantTiers
            : productTiers;

      const printableTiers = normalizePriceTiers(selectedTiers);

      return {
        ...item,
        product: item.product ? { ...item.product, availableAttributes } : null,
        imageUrl,
        productUrl,
        description: finalDescription,
        customization: readableCustomization,
        rawAttributes: rawAttrs || {},
        remarks: item.remarks ?? null,
        tiers: printableTiers,
        isPriceStartFrom, // Kirimkan flag penentu Start From
      };
    });

    return {
      ...quotation,
      validUntil: quotation.validUntil ?? null,
      items: normalizedItems,
      createdBy: quotation.user,

      // Format kompatibel dengan quotationPrint.tsx
      sales: {
        id: quotation.signerUserId ?? null,
        name: quotation.signerName ?? quotation.user?.name ?? "Goenakan Admin",
        email: quotation.signer?.email ?? quotation.user?.email ?? null,
        phone: quotation.signer?.phone ?? null,

        // Gunakan snapshot, bukan signature profil terbaru.
        signatureUrl: quotation.signerSignatureUrl ?? null,
      },
    };
  }

  // ====================================================================
  // GET QUOTATION REFERENCES (Hanya ID dan Nomor untuk Dropdown Order)
  // ====================================================================
  async getQuotationReferences() {
    try {
      return await this.prisma.quotation.findMany({
        select: {
          id: true,
          quotationNumber: true,
        },
        orderBy: {
          quotationNumber: "desc",
        },
      });
    } catch (error) {
      console.error("🔥 GET QUOTATION REFERENCES ERROR:", error);
      throw new ApiError("Gagal mengambil daftar referensi quotation.", 500);
    }
  }

  private async enqueueQuotationTracking(
    tx: Prisma.TransactionClient,
    quotationId: string,
    status: "SENT" | "ACCEPTED",
  ) {
    const quotation = await tx.quotation.findUnique({
      where: { id: quotationId },
      select: {
        id: true,
        quotationNumber: true,
        whatsappClicks: {
          orderBy: { createdAt: "asc" },
          take: 1,
          select: {
            attribution: true,
          },
        },
      },
    });

    if (!quotation) return;

    const attribution = quotation.whatsappClicks[0]?.attribution ?? null;

    const event = buildQuotationTrackingEvent({
      quotationId: quotation.id,
      quotationNumber: quotation.quotationNumber ?? quotation.id,
      status,
      attribution,
      timestamp: new Date(),
    });

    if (!event) {
      console.warn(
        `[GA4 QUOTATION SKIPPED] ${quotationId}: attribution tidak valid`,
      );
      return;
    }

    await tx.trackingOutbox.createMany({
      data: [
        {
          ...event,
          status: "PENDING",
          retryCount: 0,
          maxRetries: 5,
          nextRetryAt: new Date(),
        },
      ],
      skipDuplicates: true,
    });
  }

  async changeQuotationSigner(
    quotationId: string,
    actorUserId: string,
    data: ChangeQuotationSignerDTO,
  ) {
    if (!actorUserId) {
      throw new ApiError("Unauthorized.", 401);
    }

    if (typeof data.signerUserId !== "string" || !data.signerUserId.trim()) {
      throw new ApiError("Penandatangan wajib dipilih.", 400);
    }

    const reason = data.reason?.trim();

    if (!reason || reason.length < 10 || reason.length > 500) {
      throw new ApiError("Alasan perubahan harus 10–500 karakter.", 400);
    }

    return this.prisma.$transaction(async (tx) => {
      // ==========================================
      // 1. VALIDASI SUPER ADMIN
      // ==========================================
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: {
          id: true,
          role: {
            select: {
              name: true,
            },
          },
        },
      });

      if (!actor) {
        throw new ApiError("User tidak ditemukan.", 401);
      }

      if (actor.role.name !== "SUPER_ADMIN") {
        throw new ApiError(
          "Hanya Super Admin yang dapat mengganti penandatangan Quotation.",
          403,
        );
      }

      // ==========================================
      // 2. GET EXISTING QUOTATION
      // ==========================================
      const quotation = await tx.quotation.findUnique({
        where: { id: quotationId },
        select: {
          id: true,
          quotationNumber: true,
          userId: true,
          status: true,
          updatedAt: true,
          signerUserId: true,
          signerName: true,
          signerSignatureUrl: true,
        },
      });

      if (!quotation) {
        throw new ApiError("Quotation tidak ditemukan.", 404);
      }

      if (quotation.status === "CANCELLED") {
        throw new ApiError(
          "Penandatangan Quotation yang dibatalkan tidak dapat diubah.",
          400,
        );
      }

      // ==========================================
      // 3. VALIDASI PENANDATANGAN BARU
      // ==========================================
      const signer = await resolveDocumentSigner(
        tx,
        actorUserId,
        data.signerUserId,
      );

      const signatureUrl = signer.signerSignatureUrl?.trim();

      if (!signatureUrl) {
        throw new ApiError(
          "Sales yang dipilih belum memiliki tanda tangan.",
          400,
        );
      }

      if (quotation.signerUserId === signer.signerUserId) {
        throw new ApiError(
          "Penandatangan yang dipilih sama dengan penandatangan saat ini.",
          400,
        );
      }

      // ==========================================
      // 4. UPDATE SIGNER SNAPSHOT
      // ==========================================
      const updated = await tx.quotation.updateMany({
        where: {
          id: quotationId,
          updatedAt: quotation.updatedAt,
          status: quotation.status,
          signerUserId: quotation.signerUserId,
        },
        data: {
          signerUserId: signer.signerUserId,
          signerName: signer.signerName,
          signerSignatureUrl: signatureUrl,
          updatedById: actorUserId,
        },
      });

      if (updated.count !== 1) {
        throw new ApiError(
          "Quotation telah berubah. Muat ulang halaman dan coba lagi.",
          409,
        );
      }

      // ==========================================
      // 5. SAVE AUDIT LOG
      // ==========================================
      await tx.quotationSignerAudit.create({
        data: {
          quotationId: quotation.id,
          changedByUserId: actorUserId,

          previousSignerUserId: quotation.signerUserId,

          previousSignerName: quotation.signerName,

          previousSignatureUrl: quotation.signerSignatureUrl,

          newSignerUserId: signer.signerUserId,

          newSignerName: signer.signerName,

          newSignatureUrl: signatureUrl,

          reason,
        },
      });

      // ==========================================
      // 6. RETURN UPDATED QUOTATION
      // ==========================================
      return tx.quotation.findUniqueOrThrow({
        where: { id: quotationId },
        select: {
          id: true,
          quotationNumber: true,
          userId: true,
          status: true,
          signerUserId: true,
          signerName: true,
          signerSignatureUrl: true,
          updatedById: true,
          updatedAt: true,
        },
      });
    });
  }
}
