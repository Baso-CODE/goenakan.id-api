// src/modules/invoice/invoice.service.ts
import { InvoiceBillingMode, Prisma } from "@prisma/client";
import { format } from "date-fns";
import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { PaginationService } from "../../pagination/pagination.service";
import { PrismaService } from "../../prisma/prisma.service";
import { hasExistingGA4Purchase } from "../../tracking-outbox/ga4-purchase-idempotency.helper";
import { buildGA4Purchase } from "../../tracking-outbox/ga4-purchase.helper";
import { enqueueWebsiteMetaPurchase } from "../../tracking-outbox/website-meta-purchase.helper";
import { enqueueWhatsappPurchase } from "../../tracking-outbox/whatsapp-purchase.helper";
import { enqueueWhatsappMetaPurchase } from "../../tracking-outbox/whatsapp-meta-purchase.helper";
import { CrmPipelineSyncService } from "../crm/leads/crmPipelineSync.service";
import { resolveDocumentSigner } from "../document-signer/document-signer.helper";
import { OrderService } from "../order/order.service";
import { ChangeInvoiceSignerDTO } from "./dto/changeInvoiceSigner.dto";
import {
  CreateInvoiceDTO,
  InvoiceCategory,
  InvoiceStatus,
} from "./dto/createInvoice.dto";
import { PayInvoiceDTO } from "./dto/updateInvoice.dto";

@injectable()
export class InvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pagination: PaginationService,
    private readonly orderService: OrderService,
    private readonly crmPipelineSync?: CrmPipelineSyncService,
  ) {}

  async createInvoice(userId: string, data: CreateInvoiceDTO) {
    const {
      orderId,
      category,
      status,
      method,
      dpPercentage,
      customAmount,
      dueDate,
      paymentDate,
      paidAt,
      selectedItems,
      notes,
    } = data;
    const signer = await resolveDocumentSigner(
      this.prisma,
      userId,
      data.signerUserId,
    );
    const billingMode = data.billingMode ?? InvoiceBillingMode.STANDARD;
    if (status === InvoiceStatus.PAID)
      throw new ApiError(
        "Gunakan endpoint pembayaran untuk melunasi invoice",
        400,
      );
    if (paymentDate || paidAt)
      throw new ApiError(
        "Tanggal pembayaran hanya diisi saat konfirmasi pembayaran",
        400,
      );
    if (status === InvoiceStatus.CANCELLED || status === InvoiceStatus.OVERDUE)
      throw new ApiError("Status awal invoice harus DRAFT atau UNPAID", 400);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user)
      throw new ApiError("User tidak valid. Silakan login ulang.", 401);

    const result = await this.prisma.$transaction(
      async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: {
            client: { select: { custCode: true } },
            products: true,
            invoices: {
              where: {
                status: {
                  notIn: [InvoiceStatus.CANCELLED, InvoiceStatus.DRAFT],
                },
              },
              include: {
                items: { select: { orderProductId: true, quantity: true } },
              },
            },
          },
        });
        if (!order) {
          throw new ApiError("Order tidak ditemukan", 404);
        }

        // =====================================================
        // PREVENT INVOICE CREATION FOR CANCELLED ORDER
        // =====================================================

        if (order.status === "CANCELLED") {
          throw new ApiError(
            "Tidak dapat membuat Invoice karena Sales Order sudah dibatalkan.",
            409,
          );
        }

        if (order.products.length === 0) {
          throw new ApiError("Order belum mempunyai produk", 400);
        }

        const previousInvoices = order.invoices;
        if (
          previousInvoices.some(
            (invoice) => invoice.billingMode !== billingMode,
          )
        )
          throw new ApiError(
            "Order ini sudah mempunyai invoice dengan mode billing berbeda",
            400,
          );

        const orderTotal = new Prisma.Decimal(order.totalAmount);
        const invoicedTotal = previousInvoices.reduce(
          (sum, invoice) => sum.plus(invoice.totalAmount),
          new Prisma.Decimal(0),
        );
        const remainingValue = orderTotal.minus(invoicedTotal);
        if (remainingValue.lte(0))
          throw new ApiError("Nilai order sudah seluruhnya ditagihkan", 400);

        type OrderLine = (typeof order.products)[number];
        let itemsToBill: { orderProduct: OrderLine; quantity: number }[] = [];
        let invoiceAmount = new Prisma.Decimal(0);

        if (billingMode === InvoiceBillingMode.PARTIAL_QUANTITY) {
          if (category === InvoiceCategory.DP)
            throw new ApiError(
              "DP tidak didukung pada mode PARTIAL_QUANTITY",
              400,
            );
          if (dpPercentage !== undefined || customAmount !== undefined)
            throw new ApiError(
              "Partial billing dihitung dari quantity, bukan nominal custom",
              400,
            );
          if (!selectedItems?.length)
            throw new ApiError("Pilih produk untuk partial billing", 400);

          const uniqueIds = selectedItems.map((item) => item.orderProductId);
          if (new Set(uniqueIds).size !== uniqueIds.length)
            throw new ApiError(
              "Ada baris order yang dipilih lebih dari satu kali",
              400,
            );

          itemsToBill = selectedItems.map((selection) => {
            const line = order.products.find(
              (op) => op.id === selection.orderProductId,
            );
            if (!line)
              throw new ApiError(
                "Produk yang dipilih tidak terdapat pada order",
                400,
              );
            const quantity = Number(selection.quantity);
            if (!Number.isSafeInteger(quantity) || quantity < 1)
              throw new ApiError(
                "Quantity tagihan harus bilangan bulat positif",
                400,
              );
            const previouslyBilledQuantity = previousInvoices.reduce(
              (sum, inv) =>
                sum +
                inv.items
                  .filter((item) => item.orderProductId === line.id)
                  .reduce((itemSum, item) => itemSum + item.quantity, 0),
              0,
            );
            if (quantity > line.quantity - previouslyBilledQuantity)
              throw new ApiError(
                `Quantity ${line.productId} melebihi sisa yang belum ditagihkan`,
                400,
              );
            return { orderProduct: line, quantity };
          });
          invoiceAmount = itemsToBill.reduce(
            (sum, item) =>
              sum.plus(
                new Prisma.Decimal(item.orderProduct.unitPrice).mul(
                  item.quantity,
                ),
              ),
            new Prisma.Decimal(0),
          );
        } else {
          if (selectedItems?.length)
            throw new ApiError(
              "selectedItems hanya boleh digunakan untuk PARTIAL_QUANTITY",
              400,
            );
          itemsToBill = order.products.map((op) => ({
            orderProduct: op,
            quantity: op.quantity,
          }));
          switch (category) {
            case InvoiceCategory.FULL_PAYMENT:
              if (previousInvoices.length)
                throw new ApiError(
                  "Full payment hanya bisa menjadi invoice pertama",
                  400,
                );
              invoiceAmount = orderTotal;
              break;
            case InvoiceCategory.DP:
              if (previousInvoices.length)
                throw new ApiError(
                  "DP hanya bisa menjadi invoice pertama",
                  400,
                );
              if (
                dpPercentage === undefined ||
                dpPercentage <= 0 ||
                dpPercentage > 100
              )
                throw new ApiError(
                  "Persentase DP harus antara 1 sampai 100",
                  400,
                );
              invoiceAmount = orderTotal
                .mul(dpPercentage)
                .div(100)
                .toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
              break;
            case InvoiceCategory.INSTALLMENT:
              if (
                customAmount === undefined ||
                !Number.isFinite(customAmount) ||
                customAmount <= 0
              )
                throw new ApiError(
                  "Nominal cicilan harus lebih besar dari nol",
                  400,
                );
              invoiceAmount = new Prisma.Decimal(customAmount);
              break;
            case InvoiceCategory.REMAINING_BALANCE:
              invoiceAmount = remainingValue;
              break;
            default:
              throw new ApiError("Kategori invoice tidak dikenal", 400);
          }
        }

        if (invoiceAmount.lte(0) || invoiceAmount.gt(remainingValue))
          throw new ApiError(
            "Total invoice harus positif dan tidak boleh melebihi sisa nilai order",
            400,
          );
        if (
          notes?.some(
            (note) => new Set(note.contents).size !== note.contents.length,
          )
        )
          throw new ApiError("Terdapat isi note duplikat dalam kategori", 400);

        const invoiceItemsData = itemsToBill.map(
          ({ orderProduct: op, quantity }) => ({
            orderProductId: op.id,
            productId: op.productId,
            variantId: op.variantId,
            quantity,
            price: op.unitPrice,
            remarks: op.remarks,
            customization: op.customization
              ? (op.customization as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          }),
        );
        const created = await tx.invoice.create({
          data: {
            orderId: order.id,
            clientId: order.clientId,
            userId,
            // User yang menandatangani invoice
            signerUserId: signer.signerUserId,
            signerName: signer.signerName,
            signerSignatureUrl: signer.signerSignatureUrl,
            totalAmount: invoiceAmount,
            category,
            billingMode,
            status: status ?? InvoiceStatus.UNPAID,
            method: method ?? undefined,
            dueDate: dueDate ? new Date(dueDate) : undefined,
            items: { createMany: { data: invoiceItemsData } },
            notes: notes?.length
              ? {
                  createMany: {
                    data: notes.flatMap((note) =>
                      note.contents.map((content) => ({
                        categoryId: note.categoryId,
                        content,
                      })),
                    ),
                  },
                }
              : undefined,
          },
        });

        const now = new Date();
        const romanMonths = [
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
        const sequence = String(created.id).padStart(4, "0");
        const clientCode = order.client.custCode || "NOC";
        const invoiceNumber = `INV_${sequence}_${clientCode}_${romanMonths[now.getMonth()]}_${now.getFullYear()}`;
        return tx.invoice.update({
          where: { id: created.id },
          data: { invoiceNumber },
          include: {
            items: {
              include: { product: { select: { name: true, sku: true } } },
            },
            client: { select: { id: true, custCode: true, type: true } },
            order: { select: { orderNumber: true } },
          },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 20000,
      },
    );
    return result;
  }

  async payInvoice(invoiceId: number, data: PayInvoiceDTO) {
    // ==========================================
    // 1. VALIDASI TANGGAL PEMBAYARAN
    // ==========================================
    const paidDate = new Date(data.paymentDate);

    if (Number.isNaN(paidDate.getTime())) {
      throw new ApiError("Tanggal pembayaran tidak valid", 400);
    }

    // ==========================================
    // 2. TRANSAKSI ATOMIK
    // Invoice PAID + Tracking Outbox
    // ==========================================
    const result = await this.prisma.$transaction(
      async (tx) => {
        const invoice = await tx.invoice.findUnique({
          where: {
            id: invoiceId,
          },
          include: {
            order: {
              include: {
                purchaseChannel: {
                  select: {
                    slug: true,
                  },
                },
                webOrder: {
                  select: {
                    id: true,
                    orderNumber: true,
                    attribution: true,
                    guestEmail: true,
                    guestPhone: true,
                    subtotal: true,
                    currencyCode: true,
                    shippingCost: true,

                    // Ambil seluruh item website order.
                    items: {
                      select: {
                        productId: true,
                        variantId: true,
                        productName: true,
                        quantity: true,
                        price: true,
                        customization: true,
                      },
                    },
                  },
                },
              },
            },
            items: {
              include: {
                product: {
                  select: {
                    name: true,
                  },
                },
              },
            },
          },
        });

        if (!invoice) {
          throw new ApiError("Invoice tidak ditemukan", 404);
        }

        // ==========================================
        // VALIDASI ORDER SEBELUM PEMBAYARAN
        // ==========================================

        if (invoice.order?.status === "CANCELLED") {
          throw new ApiError(
            "Invoice tidak dapat dibayar karena Sales Order sudah dibatalkan.",
            409,
          );
        }

        // ==========================================
        // VALIDASI STATUS INVOICE
        // ==========================================

        if (invoice.status === InvoiceStatus.PAID) {
          throw new ApiError("Invoice sudah dibayar", 400);
        }

        if (invoice.status === InvoiceStatus.CANCELLED) {
          throw new ApiError("Invoice dibatalkan", 400);
        }

        if (invoice.status === InvoiceStatus.DRAFT) {
          throw new ApiError("Invoice draft tidak bisa dilunasi", 400);
        }

        if (
          invoice.status !== InvoiceStatus.UNPAID &&
          invoice.status !== InvoiceStatus.OVERDUE
        ) {
          throw new ApiError("Status invoice tidak dapat dilunasi", 400);
        }

        // ==========================================
        // GA4 - CHECK FIRST PAID INVOICE
        // ==========================================

        const previousPaidInvoice = await tx.invoice.findFirst({
          where: {
            orderId: invoice.orderId,
            id: {
              not: invoice.id,
            },
            status: InvoiceStatus.PAID,
          },
          select: {
            id: true,
          },
        });

        // ==========================================
        // 4. UPDATE INVOICE MENJADI PAID
        // ==========================================
        const updated = await tx.invoice.updateMany({
          where: {
            id: invoiceId,
            status: {
              in: [InvoiceStatus.UNPAID, InvoiceStatus.OVERDUE],
            },
          },
          data: {
            status: InvoiceStatus.PAID,
            method: data.method,
            paidAt: paidDate,
            paymentDate: paidDate,
          },
        });

        if (updated.count !== 1) {
          throw new ApiError(
            "Status invoice telah berubah. Muat ulang halaman.",
            409,
          );
        }

        // ==========================================
        // 5. PERIKSA SUMBER TRANSAKSI WEBSITE
        // ==========================================
        const order = invoice.order;

        const isWebsiteOrder =
          order?.purchaseChannel?.slug === "website" &&
          Boolean(order.webOrderId) &&
          Boolean(order.webOrder);

        // GTR3: first paid website invoice, independent of GA4.
        if (isWebsiteOrder && order?.webOrder && !previousPaidInvoice && order.salesCategory === "SALES") {
          await enqueueWebsiteMetaPurchase(tx, {
            webOrder: order.webOrder,
            clientId: order.clientId,
            paidAt: paidDate,
            currencyCode: order.currencyCode,
            orderIsTest: order.isTest,
          });
        }

        if (isWebsiteOrder && order?.webOrder && !previousPaidInvoice) {
          // ==========================================
          // GA4 PURCHASE v1.7
          // Website Order - First Paid Invoice
          // ==========================================

          const trackingOrderNumber = order.webOrder.orderNumber.trim();

          const isIdrOrder =
            order.currencyCode === "IDR" &&
            (order.webOrder.currencyCode ?? "IDR") === "IDR";

          if (!trackingOrderNumber) {
            console.warn(
              `[GA4 PURCHASE SKIPPED] Invoice ${invoice.id}: ` +
                "Website order number tidak tersedia.",
            );
          } else if (!isIdrOrder) {
            console.warn(
              `[GA4 PURCHASE SKIPPED] Invoice ${invoice.id}: ` +
                "Currency website order belum didukung.",
            );
          } else {
            // ==========================================
            // 1. IDEMPOTENCY CHECK
            // ==========================================

            const purchaseAlreadyExists = await hasExistingGA4Purchase(tx, {
              orderId: order.id,
              orderNumber: trackingOrderNumber,
            });

            if (purchaseAlreadyExists) {
              console.info(
                `[GA4 PURCHASE SKIPPED] Order ${trackingOrderNumber}: ` +
                  "Purchase sudah pernah dibuat.",
              );
            } else {
              // ==========================================
              // 2. BUILD PURCHASE PAYLOAD
              // ==========================================

              const purchasePayload = buildGA4Purchase({
                invoiceId: invoice.id,

                // Identitas transaksi dari website order.
                orderNumber: trackingOrderNumber,

                // Nilai seluruh barang, bukan nilai DP/cicilan.
                amount: order.webOrder.subtotal,
                shipping: order.webOrder.shippingCost,
                currency: "IDR",

                attribution: order.webOrder.attribution,

                paidAt: paidDate,

                // Admin invoice manual yang benar-benar transaksi nyata.
                isTestTransaction:
                  process.env.MIDTRANS_IS_PRODUCTION !== "true",

                // Seluruh item dari website order.
                items: order.webOrder.items.map((item) => ({
                  productId: item.productId,
                  variantId: item.variantId,
                  productName: item.productName,
                  quantity: item.quantity,
                  price: item.price,
                  customization: item.customization,
                })),
              });

              // ==========================================
              // 3. INSERT GA4 OUTBOX
              // ==========================================

              if (purchasePayload) {
                const inserted = await tx.trackingOutbox.createMany({
                  data: [
                    {
                      eventKey: `${trackingOrderNumber}:purchase`,
                      eventName: "purchase",
                      destination: "GA4",
                      payload: purchasePayload as Prisma.InputJsonValue,
                      status: "PENDING",
                      retryCount: 0,
                      maxRetries: 5,
                      nextRetryAt: new Date(),
                    },
                  ],
                  skipDuplicates: true,
                });

                if (inserted.count === 1) {
                  console.info(`[GA4 PURCHASE CREATED] ${trackingOrderNumber}`);
                }
              } else {
                console.warn(
                  `[GA4 PURCHASE SKIPPED] Order ${trackingOrderNumber}: ` +
                    "Attribution atau parameter GA4 tidak valid.",
                );
              }
            }
          }
        }

        // ==========================================
        // 7. GA4 PURCHASE - WHATSAPP ORDER
        // ==========================================
        if (
          order &&
          !isWebsiteOrder &&
          !previousPaidInvoice &&
          !order.webOrderId &&
          order.purchaseChannel?.slug === "whatsapp"
        ) {
          await enqueueWhatsappMetaPurchase(tx, { orderId: order.id, paidAt: paidDate });
          await enqueueWhatsappPurchase(tx, {
            orderId: order.id,

            invoiceId: invoice.id,

            paidAt: paidDate,
          });
        }

        // ==========================================
        // 8. AMBIL HASIL INVOICE TERBARU
        // ==========================================
        return tx.invoice.findUniqueOrThrow({
          where: {
            id: invoiceId,
          },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 20000,
      },
    );

    // ==========================================
    // 9. PERTAHANKAN PROSES BISNIS SEBELUMNYA
    // ==========================================
    if (result.orderId) {
      try {
        await this.orderService.checkAndDeleteClientPoIfNeeded(result.orderId);
      } catch (error) {
        console.error("Gagal memeriksa PO client setelah pembayaran:", error);
      }
    }

    if (result.clientId) {
      this.crmPipelineSync
        ?.syncByClientId(
          result.clientId,
          `Invoice ${result.invoiceNumber || result.id} PAID`,
          result.userId,
        )
        .catch((err) =>
          console.warn("[CRM Pipeline Sync - payInvoice]", err?.message || err),
        );
    }

    return result;
  }

  async deleteInvoice(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ApiError("ID invoice tidak valid", 400);
    }

    return this.prisma.$transaction(async (tx) => {
      const invoice = await tx.invoice.findUnique({
        where: { id },
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          _count: {
            select: {
              refunds: true,
            },
          },
        },
      });

      if (!invoice) {
        throw new ApiError("Invoice tidak ditemukan", 404);
      }

      if (invoice.status === InvoiceStatus.PAID) {
        throw new ApiError(
          "Invoice yang sudah dibayar tidak dapat dihapus",
          400,
        );
      }
      if (invoice._count.refunds > 0) {
        throw new ApiError(
          "Invoice memiliki riwayat refund dan tidak dapat dihapus.",
          409,
        );
      }

      await tx.invoiceItem.deleteMany({
        where: { invoiceId: id },
      });

      await tx.invoiceNote.deleteMany({
        where: { invoiceId: id },
      });

      await tx.invoice.delete({
        where: { id },
      });

      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        message: "Invoice berhasil dihapus",
      };
    });
  }

  async getAllInvoices(query: {
    page?: number;
    take?: number;
    search?: string;
    status?: string;
    category?: string;
    startDate?: string;
    endDate?: string;
  }) {
    const where: any = {};

    if (query.search && query.search.trim() !== "") {
      const searchTerm = query.search.trim();
      where.OR = [
        { invoiceNumber: { contains: searchTerm } },
        {
          client: {
            b2b: { is: { companyName: { contains: searchTerm } } },
          },
        },
        {
          client: {
            b2c: { is: { name: { contains: searchTerm } } },
          },
        },
        { order: { is: { orderNumber: { contains: searchTerm } } } },
      ];
    }

    // 2. Filter Status & Kategori
    if (query.status && query.status !== "ALL") {
      where.status = query.status;
    }

    if (query.category && query.category !== "ALL") {
      where.category = query.category;
    }

    // 3. Filter Tanggal (Berdasarkan CreatedAt)
    if (query.startDate || query.endDate) {
      const dateFilter: any = {};

      if (query.startDate) {
        const start = new Date(query.startDate);
        if (!isNaN(start.getTime())) {
          dateFilter.gte = start;
        }
      }

      if (query.endDate) {
        const end = new Date(query.endDate);
        if (!isNaN(end.getTime())) {
          end.setDate(end.getDate() + 1);
          dateFilter.lt = end;
        }
      }

      if (Object.keys(dateFilter).length > 0) {
        where.createdAt = dateFilter;
      }
    }

    // === Pagination & Query Data ===
    const count = await this.prisma.invoice.count({ where });

    const invoices = await this.prisma.invoice.findMany({
      where,
      skip: (Number(query.page || 1) - 1) * Number(query.take || 10),
      take: Number(query.take || 10),
      orderBy: { createdAt: "desc" },
      include: {
        client: {
          include: { b2b: true, b2c: true },
        },
        order: {
          select: {
            orderNumber: true,
            currencyCode: true,
            salesCategory: true,
          },
        },
        _count: {
          select: { items: true },
        },
      },
    });

    const formattedData = invoices.map((inv) => {
      let clientName = "-";
      if (inv.client?.b2b) {
        clientName = inv.client.b2b.companyName;
      } else if (inv.client?.b2c) {
        clientName = inv.client.b2c.name;
      }

      return {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.createdAt,
        dueDate: inv.dueDate,
        orderNumber: inv.order?.orderNumber || "-",
        clientName: clientName,
        category: inv.category,
        totalAmount: Number(inv.totalAmount),
        currencyCode: inv.order?.currencyCode || "IDR",
        status: inv.status,
        method: inv.method || "-",
        totalItems: inv._count.items,
      };
    });

    const meta = this.pagination.generateMeta({
      page: Number(query.page || 1),
      take: Number(query.take || 10),
      count,
    });

    return { data: formattedData, meta };
  }

  async getInvoiceDetail(id: number) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        client: {
          include: {
            b2b: { include: { department: true, pics: true } },
            b2c: true,
          },
        },
        order: {
          select: {
            id: true,
            orderNumber: true,
            dateOrder: true,
            totalAmount: true,
            currencyCode: true,
            salesCategory: true,
            invoices: {
              select: {
                id: true,
                invoiceNumber: true,
                category: true,
                billingMode: true,
                status: true,
                totalAmount: true,
                paidAt: true,
                paymentDate: true,
                createdAt: true,
              },
              orderBy: { id: "asc" },
            },
            createdBy: {
              select: {
                name: true,
                phone: true,
                image: true,
              },
            },
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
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
            orderProduct: {
              select: {
                id: true,
                quantity: true,
                unitPrice: true,
                selectedAttributes: true,
                customization: true,
              },
            },

            product: {
              select: {
                name: true,
                sku: true,
                materialType: true,
                attributeValues: {
                  select: {
                    attributeValue: {
                      select: {
                        id: true,
                        value: true,
                        attribute: {
                          select: {
                            id: true,
                            name: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },

            variant: {
              select: {
                variantName: true,
                sku: true,
              },
            },
          },
        },
        notes: {
          include: { category: true },
        },
      },
    });

    if (!invoice) {
      throw new ApiError("Invoice not found", 404);
    }

    const allInvoices = invoice.order?.invoices ?? [];

    const activeInvoices = allInvoices.filter(
      (item) =>
        item.status !== InvoiceStatus.CANCELLED &&
        item.status !== InvoiceStatus.DRAFT,
    );

    const previousInvoices = activeInvoices.filter(
      (item) => item.id < invoice.id,
    );

    const previousInvoice = previousInvoices.at(-1) ?? null;

    const totalPreviouslyInvoiced = previousInvoices.reduce(
      (sum, item) => sum.plus(item.totalAmount),
      new Prisma.Decimal(0),
    );

    const totalPreviousPaid = previousInvoices
      .filter((item) => item.status === InvoiceStatus.PAID)
      .reduce((sum, item) => sum.plus(item.totalAmount), new Prisma.Decimal(0));

    const totalInvoiced = activeInvoices.reduce(
      (sum, item) => sum.plus(item.totalAmount),
      new Prisma.Decimal(0),
    );

    const totalPaid = activeInvoices
      .filter((item) => item.status === InvoiceStatus.PAID)
      .reduce((sum, item) => sum.plus(item.totalAmount), new Prisma.Decimal(0));

    const orderTotal = new Prisma.Decimal(
      invoice.order?.totalAmount ?? invoice.totalAmount,
    );

    const formattedItems = invoice.items.map((item) => {
      const parseJson = (value: unknown): unknown => {
        if (typeof value !== "string") return value;

        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      };

      const selectedAttributes = parseJson(
        item.orderProduct?.selectedAttributes ?? null,
      );

      const customization = parseJson(
        item.customization ?? item.orderProduct?.customization ?? null,
      );

      const attributeLookup = new Map<
        string,
        { name: string; value: string }
      >();

      for (const entry of item.product.attributeValues) {
        const attributeValue = entry.attributeValue;

        attributeLookup.set(attributeValue.id, {
          name: attributeValue.attribute.name,
          value: attributeValue.value.split("|", 1)[0].trim(),
        });
      }

      const grouped = new Map<string, Set<string>>();

      if (
        selectedAttributes &&
        typeof selectedAttributes === "object" &&
        !Array.isArray(selectedAttributes)
      ) {
        for (const rawValue of Object.values(
          selectedAttributes as Record<string, unknown>,
        )) {
          const values = Array.isArray(rawValue) ? rawValue : [rawValue];

          for (const value of values) {
            if (typeof value !== "string") continue;

            const matched = attributeLookup.get(value);

            if (!matched) continue;

            if (!grouped.has(matched.name)) {
              grouped.set(matched.name, new Set());
            }

            grouped.get(matched.name)!.add(matched.value);
          }
        }
      }

      const displayAttributes = Array.from(grouped.entries()).map(
        ([name, values]) => ({
          name,
          value: Array.from(values).join(", "),
        }),
      );

      return {
        ...item,
        selectedAttributes,
        customization,
        displayAttributes,
      };
    });

    return {
      ...invoice,

      signerInfo: {
        id: invoice.signerUserId ?? null,
        name: invoice.signerName ?? invoice.user?.name ?? "Goenakan Admin",
        email: invoice.signer?.email ?? invoice.user?.email ?? null,
        phone: invoice.signer?.phone ?? invoice.user?.phone ?? null,
        signatureUrl: invoice.signerSignatureUrl ?? null,
      },

      items: formattedItems,
      previousInvoice,
      totalPreviousPaid: totalPreviousPaid.toNumber(),
      totalPreviouslyInvoiced: totalPreviouslyInvoiced.toNumber(),
      totalInvoiced: totalInvoiced.toNumber(),
      totalPaid: totalPaid.toNumber(),
      remainingToInvoice: Prisma.Decimal.max(
        orderTotal.minus(totalInvoiced),
        0,
      ).toNumber(),
      outstandingPayment: Prisma.Decimal.max(
        totalInvoiced.minus(totalPaid),
        0,
      ).toNumber(),
    };
  }

  async getMonthlyRevenueChart(month: number, year: number) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new ApiError("Bulan tidak valid", 400);
    }

    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new ApiError("Tahun tidak valid", 400);
    }

    const wibOffset = 7 * 60 * 60 * 1000;

    const startDate = new Date(Date.UTC(year, month - 1, 1) - wibOffset);

    const endDate = new Date(Date.UTC(year, month, 1) - wibOffset);

    const invoices = await this.prisma.invoice.findMany({
      where: {
        status: InvoiceStatus.PAID,
        paidAt: {
          gte: startDate,
          lt: endDate,
        },
      },
      select: {
        paidAt: true,
        totalAmount: true,
      },
    });

    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

    const revenueByDay = new Map<number, number>();

    for (const invoice of invoices) {
      if (!invoice.paidAt) continue;

      const localDate = new Date(invoice.paidAt.getTime() + wibOffset);

      const day = localDate.getUTCDate();

      revenueByDay.set(
        day,
        (revenueByDay.get(day) || 0) + Number(invoice.totalAmount),
      );
    }

    return Array.from({ length: daysInMonth }, (_, index) => {
      const day = index + 1;

      const date = new Date(Date.UTC(year, month - 1, day));

      return {
        date: format(date, "dd MMM"),
        revenue: revenueByDay.get(day) || 0,
      };
    });
  }

  async changeInvoiceSigner(
    invoiceId: number,
    actorUserId: string,
    data: ChangeInvoiceSignerDTO,
  ) {
    if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) {
      throw new ApiError("ID Invoice tidak valid.", 400);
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
            select: { name: true },
          },
        },
      });

      if (!actor) {
        throw new ApiError("User tidak ditemukan.", 401);
      }

      if (actor.role.name !== "SUPER_ADMIN") {
        throw new ApiError(
          "Hanya Super Admin yang dapat mengganti penandatangan Invoice.",
          403,
        );
      }

      // ==========================================
      // 2. AMBIL INVOICE SEBELUM PERUBAHAN
      // ==========================================
      const invoice = await tx.invoice.findUnique({
        where: { id: invoiceId },
        select: {
          id: true,
          invoiceNumber: true,
          userId: true,
          status: true,
          signerUserId: true,
          signerName: true,
          signerSignatureUrl: true,
        },
      });

      if (!invoice) {
        throw new ApiError("Invoice tidak ditemukan.", 404);
      }

      if (invoice.status === "CANCELLED") {
        throw new ApiError(
          "Penandatangan Invoice yang dibatalkan tidak dapat diubah.",
          400,
        );
      }

      // ==========================================
      // 3. VALIDASI SALES PENGGANTI
      // ==========================================
      const signer = await tx.user.findUnique({
        where: { id: data.signerUserId },
        select: {
          id: true,
          name: true,
          signatureUrl: true,
          role: {
            select: { name: true },
          },
        },
      });

      if (!signer) {
        throw new ApiError("User penandatangan tidak ditemukan.", 404);
      }

      if (!["SUPER_ADMIN", "ADMIN_SALES"].includes(signer.role.name)) {
        throw new ApiError(
          "Penandatangan harus memiliki role ADMIN_SALES atau SUPER_ADMIN.",
          400,
        );
      }

      const signerName = signer.name?.trim();
      const signatureUrl = signer.signatureUrl?.trim();

      if (!signerName) {
        throw new ApiError("Nama penandatangan belum tersedia.", 400);
      }

      if (!signatureUrl) {
        throw new ApiError(
          "Sales yang dipilih belum memiliki tanda tangan.",
          400,
        );
      }

      if (invoice.signerUserId === signer.id) {
        throw new ApiError(
          "Penandatangan yang dipilih sama dengan penandatangan saat ini.",
          400,
        );
      }

      // ==========================================
      // 4. UPDATE SNAPSHOT INVOICE
      // ==========================================
      // Kondisi signerUserId melindungi dari
      // perubahan bersamaan oleh dua admin.
      const updated = await tx.invoice.updateMany({
        where: {
          id: invoiceId,
          signerUserId: invoice.signerUserId,
        },
        data: {
          signerUserId: signer.id,
          signerName,
          signerSignatureUrl: signatureUrl,
        },
      });

      if (updated.count !== 1) {
        throw new ApiError(
          "Penandatangan telah berubah. Muat ulang Invoice dan coba lagi.",
          409,
        );
      }

      // ==========================================
      // 5. SIMPAN AUDIT LOG
      // ==========================================
      await tx.invoiceSignerAudit.create({
        data: {
          invoiceId: invoice.id,
          changedByUserId: actor.id,
          previousSignerUserId: invoice.signerUserId,
          previousSignerName: invoice.signerName,
          previousSignatureUrl: invoice.signerSignatureUrl,
          newSignerUserId: signer.id,
          newSignerName: signerName,
          newSignatureUrl: signatureUrl,
          reason,
        },
      });

      // ==========================================
      // 6. RETURN DATA TERBARU
      // ==========================================
      return tx.invoice.findUniqueOrThrow({
        where: { id: invoiceId },
        select: {
          id: true,
          invoiceNumber: true,
          userId: true,
          status: true,
          signerUserId: true,
          signerName: true,
          signerSignatureUrl: true,
        },
      });
    });
  }
}
