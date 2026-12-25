import {
  ClientType,
  InvoiceBillingMode,
  InvoiceCategory,
  InvoiceStatus,
  PaymentMethod,
  Prisma,
  SalesCategory,
  TransactionType,
  WebOrderStatus,
} from "@prisma/client";

import { injectable } from "tsyringe";
import { coreApi, snap } from "../../../lib/midtrans";
import { checkoutUnitRupiah, lookupCheckoutAttribute, paymentSnapshot, signedNotificationOrderId, storedRupiah, verifiedMidtransStatus } from "./payment-integrity.helper";
import { ApiError } from "../../../utils/api-error";
import { SHIPPING_ADDRESS_ERROR_PREFIX, shippingAddressIssueMessage, validateCheckoutAddress } from "../../../utils/shipping-address";
import { isPositiveIntegerQuantity, minimumFromTiers, minimumOrderQuantityError } from "../../../utils/minimum-order-quantity";
import {
  buildB2BIdentityKey,
  buildB2CIdentityKey,
  findClientByPhone,
  normalizeClientPhone,
} from "../../../utils/client-identity";
import { CounterService } from "../../../utils/counter.service";
import { PrismaService } from "../../prisma/prisma.service";
import { hasExistingGA4Purchase } from "../../tracking-outbox/ga4-purchase-idempotency.helper";
import { buildGA4Purchase } from "../../tracking-outbox/ga4-purchase.helper";
import { captureWebsiteMetaAttribution, enqueueWebsiteMetaPurchase } from "../../tracking-outbox/website-meta-purchase.helper";
import type { CheckoutRequestContext } from "../../tracking-outbox/website-meta-purchase.helper";
import { EmailService } from "../auth-client/email.service";
import { CreateWebOrderDTO } from "./dto/web-order.dto";
import {
  generateGuestOrderToken,
  hashGuestOrderToken,
  verifyGuestOrderToken,
} from "./guest-order-access";

@injectable()
export class WebOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly counterService: CounterService,
    private readonly emailService: EmailService,
  ) {}

  // ====================================================================
  // HELPER: GENERATE ORDER NUMBER (Format: GI-SO260700001)
  // ====================================================================
  private async generateOrderNumber(
    tx: any,
    category: "SALES" | "SAMPLE",
  ): Promise<string> {
    const formCode = category === "SALES" ? "SO" : "SN";
    const periodYYMM = this.counterService.getCurrentPeriodYYMM();
    const counterType = `${formCode}_${periodYYMM}`;

    const sequence = await this.counterService.getNextFormattedNumber(
      tx,
      counterType,
      periodYYMM,
      5,
    );

    return `GI-${formCode}${periodYYMM}${sequence}`;
  }

  // Never serialize the guest capability hash or tracking attribution to customers.
  // The raw guest capability is returned only once, by createOrder.
  private toCustomerOrder<T extends { guestAccessTokenHash: unknown; attribution: unknown }>(order: T) {
    const { guestAccessTokenHash: _hash, attribution: _attribution, ...publicOrder } = order;
    return publicOrder;
  }

  private assertOrderOwner(
    order: { profileId: string | null; guestAccessTokenHash: string | null } | null,
    profileId: string | null,
    guestToken?: string,
  ): void {
    if (!order) throw new ApiError("Pesanan tidak ditemukan", 404);

    if (order.profileId !== null) {
      if (!profileId || profileId !== order.profileId) {
        throw new ApiError("Anda tidak memiliki akses ke pesanan ini", 403);
      }
      return;
    }

    if (!verifyGuestOrderToken(guestToken, order.guestAccessTokenHash)) {
      throw new ApiError("Token akses pesanan tidak valid", 403);
    }
  }

  async getMyOrders(profileId: string, query: any) {
    if (!profileId) throw new ApiError("Silakan login terlebih dahulu", 401);
    const { status } = query;

    const orders = await this.prisma.webOrder.findMany({
      where: {
        profileId: profileId,
        ...(status && { status: status as WebOrderStatus }),
      },
      include: {
        items: {
          include: {
            product: {
              select: {
                images: {
                  select: { id: true, url: true, isFeatured: true, altText: true, sortOrder: true },
                },
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });
    return orders.map((order) => this.toCustomerOrder(order));
  }

  async getOrderDetail(profileId: string | null, orderId: string, guestToken?: string) {
    const order = await this.prisma.webOrder.findUnique({
      where: {
        id: orderId,
      },
      include: {
        items: {
          include: {
            product: {
              // Catalog presentation fields only; never return vendor-price links,
              // conversion/cost adjustments or internal Potential Product metadata.
              select: {
                id: true,
                name: true,
                name_en: true,
                sku: true,
                slug: true,
                description: true,
                description_en: true,
                uom: true,
                basePrice: true,
                basePriceAir: true,
                currencyCode: true,
                isCustom: true,
                isSample: true,
                isMadeByOrder: true,
                images: {
                  take: 1,
                  select: { id: true, url: true, isFeatured: true, altText: true, sortOrder: true },
                },
                materialType: { select: { id: true, name: true, slug: true } },
              },
            },
            variant: {
              select: {
                id: true,
                productId: true,
                sku: true,
                variantName: true,
                price: true,
                priceAir: true,
                description: true,
                images: {
                  take: 1,
                  select: { id: true, url: true, isFeatured: true, altText: true },
                },
                attributeValues: {
                  select: {
                    id: true,
                    attributeValueId: true,
                    attributeValue: {
                      select: {
                        id: true,
                        value: true,
                        value_en: true,
                        attribute: { select: { id: true, name: true, name_en: true, slug: true, type: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new ApiError("Pesanan tidak ditemukan", 404);
    }

    // Authorize the exact record being returned, including direct service calls.
    this.assertOrderOwner(order, profileId, guestToken);
    return this.toCustomerOrder(order);
  }

  async cancelOrder(profileId: string, orderId: string, reason: string) {
    if (!profileId) throw new ApiError("Silakan login terlebih dahulu", 401);
    // A locally cancelled order does not cancel a payable Midtrans session.
    // Keep active/uncertain attempts blocked; admin must verify them at Midtrans.
    const blocked = ["CREATING", "PENDING", "PAID"] as const;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const order = await tx.webOrder.findFirst({
          where: { id: orderId, profileId },
          include: { paymentAttempts: { where: { status: { in: [...blocked] } }, select: { id: true } } },
        });
        if (!order) throw new ApiError("Order tidak ditemukan", 404);
        if (order.status !== "PENDING_PAYMENT") {
          throw new ApiError("Pesanan sudah diproses dan tidak dapat dibatalkan", 400);
        }
        if (order.paymentAttempts.length) {
          throw new ApiError("Sesi pembayaran masih aktif atau perlu diperiksa. Hubungi admin sebelum membatalkan.", 409);
        }
        const cancelled = await tx.webOrder.update({
          where: { id: orderId, profileId, status: "PENDING_PAYMENT",
            paymentAttempts: { none: { status: { in: [...blocked] } } } },
          data: { status: "CANCELLED", canceledReason: reason },
        });
        return this.toCustomerOrder(cancelled);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2034" || error.code === "P2025")) {
        throw new ApiError("Status pembayaran berubah. Muat ulang pesanan sebelum membatalkan.", 409);
      }
      throw error;
    }
  }

  private parseCheckoutOptions(value: unknown): Record<string, any> | null {
    if (value === undefined || value === null || value === "") return null;
    let parsed: unknown = value;
    if (typeof value === "string") {
      try { parsed = JSON.parse(value); }
      catch { throw new ApiError("Konfigurasi produk tidak valid", 400); }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError("Konfigurasi produk tidak valid", 400);
    }
    return parsed as Record<string, any>;
  }

  // === CREATE NEW ORDER (DENGAN KALKULASI TIER & PRICE MODIFIER ATRIBUT TEKS) ===
  async createOrder(data: CreateWebOrderDTO, profileId: string | null, requestContext?: CheckoutRequestContext) {
    const { form: rawForm, items, note, shippingCost } = data;
    // Existing storefront sends 0: no authoritative shipping quote engine exists.
    // Reject arbitrary client fees instead of silently changing the charge.
    if (shippingCost !== undefined && shippingCost !== 0) {
      throw new ApiError("Biaya pengiriman harus mengikuti tarif checkout yang berlaku", 400);
    }
    const address = validateCheckoutAddress(rawForm);
    if (address.issues.length) {
      throw new ApiError(SHIPPING_ADDRESS_ERROR_PREFIX + shippingAddressIssueMessage(address.issues), 400);
    }
    const form = {
      ...address.values,
      fullName: address.values.recipient,
      email: address.values.email || undefined,
      address: address.values.fullAddress,
    };

    // The create route accepts both guest and signed-in requests.
    // Validate quantities even when clients bypass the storefront.
    if (!Array.isArray(items) || items.length === 0) {
      throw new ApiError("Pesanan harus berisi minimal satu produk.", 400);
    }
    if (items.some((item) => !item || !isPositiveIntegerQuantity(item.quantity))) {
      throw new ApiError("Jumlah produk harus berupa bilangan bulat positif.", 400);
    }

    // Do not persist a new checkout (the browser subsequently clears its cart)
    // when the API has no credentials to initiate and verify its payment.
    if (!process.env.MIDTRANS_SERVER_KEY?.trim() || !process.env.MIDTRANS_SIGNATURE_SECRET_KEY?.trim()) {
      throw new ApiError("Konfigurasi pembayaran Midtrans belum tersedia", 503);
    }

    const normalizedPrimaryPhone = normalizeClientPhone(form.phone);
    if (!normalizedPrimaryPhone) {
      throw new ApiError("Nomor HP utama pelanggan tidak valid", 400);
    }
    // Block B2B/B2C phone collisions BEFORE the customer starts payment.
    // This does not authenticate a customer or link any User account.
    const profile = profileId
      ? await this.prisma.customerProfile.findUnique({
          where: { id: profileId },
          select: { userId: true, accountType: true },
        })
      : null;
    const expectedClientType =
      profile?.accountType === "CORPORATE" ? ClientType.B2B : ClientType.B2C;
    const phoneOwner = await findClientByPhone(this.prisma, form.phone);
    if (phoneOwner && phoneOwner.type !== expectedClientType) {
      throw new ApiError(
        "Nomor HP ini sudah terdaftar pada tipe Client berbeda. Hubungi admin.",
        409,
      );
    }
    // Never let an anonymous order use a CRM identity already owned by a
    // registered User. That would attribute sales/invoices to another account.
    if (!profile?.userId && phoneOwner?.userId) {
      throw new ApiError(
        "Nomor HP terhubung ke akun pelanggan. Silakan login untuk memesan.",
        409,
      );
    }
    if (
      profile?.userId &&
      phoneOwner?.userId &&
      phoneOwner.userId !== profile.userId
    ) {
      throw new ApiError(
        "Nomor HP ini telah terhubung ke akun pelanggan lain.",
        409,
      );
    }
    if (profile?.userId && phoneOwner) {
      const linkedClient = await this.prisma.client.findUnique({
        where: { userId: profile.userId },
      });
      if (linkedClient && linkedClient.id !== phoneOwner.id) {
        throw new ApiError(
          "Nomor HP tidak sesuai dengan identitas Client akun ini.",
          409,
        );
      }
    }

    // A stable B2C identity is required before accepting a web order.
    if (!buildB2CIdentityKey(form.fullName, form.phone)) {
      throw new ApiError(
        "Nama lengkap dan nomor HP yang valid wajib diisi",
        400,
      );
    }

    if (profileId) {
      const customerProfile = await this.prisma.customerProfile.findUnique({
        where: { id: profileId },
        select: { accountType: true, companyName: true },
      });
      if (
        customerProfile?.accountType === "CORPORATE" &&
        !buildB2BIdentityKey(customerProfile.companyName, form.phone)
      ) {
        throw new ApiError(
          "Nama perusahaan dan nomor telepon valid wajib diisi untuk checkout Corporate",
          400,
        );
      }
    }

    const validatedItems = await Promise.all(
      items.map(async (item: any, index: number) => {
        const dbProduct = await this.prisma.product.findUnique({
          where: { id: item.productId },
          include: { priceTiers: { orderBy: { minQuantity: "desc" } } },
        });

        if (!dbProduct || dbProduct.potentialKey || dbProduct.isActive === false) {
          throw new ApiError(
            `Produk dengan ID ${item.productId} tidak ditemukan`,
            404,
          );
        }

        const parsedCustomization = this.parseCheckoutOptions(item.customization);
        if (parsedCustomization?.freightMode != null &&
            parsedCustomization.freightMode !== "SEA" && parsedCustomization.freightMode !== "AIR") {
          throw new ApiError("Pilihan pengiriman produk tidak valid", 400);
        }
        const isAir = parsedCustomization?.freightMode === "AIR";

        let actualPrice =
          isAir && dbProduct.basePriceAir
            ? Number(dbProduct.basePriceAir)
            : Number(dbProduct.basePrice);
        let productName = dbProduct.name;

        const allProductTiers = dbProduct.priceTiers || [];
        const filteredProductTiers = isAir
          ? allProductTiers.filter((t: any) => t.freightMode === "AIR")
          : allProductTiers.filter(
              (t: any) => !t.freightMode || t.freightMode === "SEA",
            );
        let activeTiers: any[] =
          filteredProductTiers.length > 0
            ? filteredProductTiers
            : allProductTiers;

        if (item.variantId) {
          const dbVariant = await this.prisma.productVariant.findUnique({
            where: { id: item.variantId },
            include: { priceTiers: { orderBy: { minQuantity: "desc" } } },
          });

          if (!dbVariant) {
            throw new ApiError(
              `Varian produk dengan ID ${item.variantId} tidak ditemukan`,
              404,
            );
          }

          if (dbVariant.productId !== dbProduct.id) {
            throw new ApiError("Varian tidak sesuai dengan produk yang dipilih.", 400);
          }

          if (isAir && dbVariant.priceAir) {
            actualPrice = Number(dbVariant.priceAir);
          } else {
            actualPrice = Number(dbVariant.price ?? actualPrice);
          }
          productName = `${dbProduct.name} - ${dbVariant.variantName || "Varian"}`;

          const allVariantTiers = dbVariant.priceTiers || [];
          const filteredVariantTiers = isAir
            ? allVariantTiers.filter((t: any) => t.freightMode === "AIR")
            : allVariantTiers.filter(
                (t: any) => !t.freightMode || t.freightMode === "SEA",
              );

          if (filteredVariantTiers.length > 0) {
            activeTiers = filteredVariantTiers;
          } else if (allVariantTiers.length > 0) {
            activeTiers = allVariantTiers;
          } else if (activeTiers.length > 0 && dbVariant.price) {
            const vBase =
              isAir && dbProduct.basePriceAir
                ? Number(dbProduct.basePriceAir)
                : Number(dbProduct.basePrice);
            const diff = actualPrice - vBase;
            activeTiers = activeTiers.map((t) => ({
              ...t,
              price: Number(t.price) + diff,
            }));
          }
        }

        // The DB-derived minimum applies per configured order line, before
        // generating an order number, creating the order or starting payment.
        const moqError = minimumOrderQuantityError(
          item.quantity,
          minimumFromTiers(activeTiers),
          productName,
        );
        if (moqError) throw new ApiError(moqError, 400);

        const matchedTier = activeTiers.find(
          (tier) => item.quantity >= tier.minQuantity,
        );
        if (matchedTier) {
          actualPrice = Number(matchedTier.price);
        }

        const parsedSelectedAttributes = this.parseCheckoutOptions(item.selectedAttributes);
        let attributePriceAddition = 0;
        for (const [attrName, attrValue] of Object.entries(parsedSelectedAttributes ?? {})) {
          if (attrValue === null || attrValue === "") continue;
          if (typeof attrValue !== "string") {
            throw new ApiError("Pilihan atribut produk tidak valid", 400);
          }
          // Preserve the catalog modifier lookup shared with the existing cart.
          // Do not swallow malformed JSON or DB lookup failures (undercharging).
          const dbAttrValue = await lookupCheckoutAttribute(attrValue, filter =>
            this.prisma.productAttributeValue.findFirst({
              where: {
                productId: item.productId,
                attribute: { name: { equals: attrName } },
                attributeValue: { value: filter },
              },
            }),
          );
          if (dbAttrValue) attributePriceAddition += Number(dbAttrValue.priceModifier ?? 0);
        }

        const finalItemPrice = checkoutUnitRupiah(actualPrice + attributePriceAddition);
        if (finalItemPrice === null || !Number.isSafeInteger(finalItemPrice * item.quantity)) {
          throw new ApiError("Nominal produk tidak valid", 400);
        }
        const actualTotalItem = finalItemPrice * item.quantity;

        return {
          productName,
          quantity: item.quantity,
          price: finalItemPrice,
          total: actualTotalItem,

          // Konfigurasi masing-masing item
          customization: parsedCustomization as any,
          selectedAttributes: parsedSelectedAttributes as any,
          notes: item.notes ?? null,

          product: {
            connect: {
              id: item.productId,
            },
          },

          ...(item.variantId && {
            variant: {
              connect: {
                id: item.variantId,
              },
            },
          }),
        };
      }),
    );

    const actualShippingCost = 0;
    const calculatedSubtotal = validatedItems.reduce((total, item) => total + item.total, 0);
    const calculatedTotalAmount = calculatedSubtotal;
    if (!Number.isSafeInteger(calculatedTotalAmount) || calculatedTotalAmount <= 0) {
      throw new ApiError("Nominal pesanan tidak valid", 400);
    }

    const orderNumber = await this.prisma.$transaction(async (tx) => {
      return await this.generateOrderNumber(tx, "SALES");
    });

    const guestAccessToken = profileId ? null : generateGuestOrderToken();

    const createdWebOrder = await this.prisma.webOrder.create({
      data: {
        orderNumber: orderNumber,
        profileId: profileId,
        guestAccessTokenHash: guestAccessToken
          ? hashGuestOrderToken(guestAccessToken)
          : null,
        guestName: form.fullName,
        guestEmail: form.email,
        guestPhone: form.phone,
        customerNote: note || null,
        attribution: captureWebsiteMetaAttribution(data.attribution, requestContext) as Prisma.InputJsonValue,

        shippingAddress: {
          recipient: form.fullName,
          phone: form.phone,
          country: form.country,
          province: form.province,
          city: form.city,
          district: form.district,
          subDistrict: form.subDistrict,
          postalCode: form.postalCode,
          fullAddress: form.address,
        },

        subtotal: calculatedSubtotal,
        shippingCost: actualShippingCost,
        totalAmount: calculatedTotalAmount,
        currencyCode: "IDR",
        status: "PENDING_PAYMENT",

        items: {
          create: validatedItems,
        },
      },
      include: {
        items: true,
      },
    });

    return {
      ...this.toCustomerOrder(createdWebOrder),
      guestAccessToken,
    };
  }

  private mapMidtransPaymentMethod(paymentType: string): PaymentMethod | null {
    const method = paymentType?.toLowerCase();

    if (method === "credit_card") return PaymentMethod.CREDIT_CARD;

    if (method === "qris") return PaymentMethod.QRIS;

    if (
      [
        "bank_transfer",
        "echannel",
        "permata",
        "bca_klikpay",
        "bca_klikbca",
        "bri_epay",
      ].includes(method)
    ) {
      return PaymentMethod.BANK_TRANSFER;
    }

    return null;
  }

  // =========================================================================
  // 🌟 FUNGSI: PROSES KONVERSI KE SISTEM UTAMA (ORDER & CLIENT)
  // =========================================================================

  private async processPaidWebOrder(
    orderNumber: string,
    paymentMethod: string,
    paymentAttemptId: string,
    midtransTransactionId: string,
    verifiedAmount: number,
  ) {
    console.log("[MIDTRANS] Processing verified payment");

    try {
      const resultData = await this.prisma.$transaction(
        async (tx) => {
          const webOrder = await tx.webOrder.findUnique({
            where: { orderNumber },
            include: {
              profile: true,
              items: true,
            },
          });

          if (!webOrder) {
            throw new ApiError("Web Order tidak ditemukan", 404);
          }

          const paymentAttempt = await tx.webPaymentAttempt.findUnique({ where: { id: paymentAttemptId } });
          if (!paymentAttempt || paymentAttempt.webOrderId !== webOrder.id ||
              paymentAttempt.currencyCode !== "IDR" || (webOrder.currencyCode ?? "IDR") !== "IDR" ||
              storedRupiah(paymentAttempt.amount) !== verifiedAmount ||
              storedRupiah(webOrder.totalAmount) !== verifiedAmount ||
              (paymentAttempt.midtransTransactionId && paymentAttempt.midtransTransactionId !== midtransTransactionId)) {
            throw new ApiError("Pembayaran perlu pemeriksaan", 503);
          }

          const primaryFinance = await tx.financeTransaction.findFirst({
            where: { referenceNumber: `MIDTRANS:${paymentAttemptId}`, type: "INCOME" },
            select: { id: true },
          });
          if (primaryFinance) {
            if (paymentAttempt.status !== "PAID" || webOrder.status === "PENDING_PAYMENT" || webOrder.status === "CANCELLED") {
              throw new ApiError("Catatan pembayaran perlu pemeriksaan", 503);
            }
            return { outcome: "alreadyProcessed" as const };
          }
          const otherPaidAttempt = await tx.webPaymentAttempt.findFirst({
            where: { webOrderId: webOrder.id, id: { not: paymentAttemptId }, status: "PAID" },
            select: { id: true },
          });

          // Persist confirmed extra/late payments without automatic fulfillment,
          // second invoice, duplicate analytics, or automatic refund. A PAID
          // attempt without its INCOME entry is a durable reconciliation signal.
          const needsReview = paymentAttempt.status === "PAID" || Boolean(otherPaidAttempt) ||
            webOrder.status !== "PENDING_PAYMENT" ||
            !paymentSnapshot(webOrder);
          if (needsReview) {
            if (paymentAttempt.status !== "PAID") {
              const updated = await tx.webPaymentAttempt.updateMany({
                where: { id: paymentAttemptId, webOrderId: webOrder.id, status: { not: "PAID" },
                  OR: [{ midtransTransactionId: null }, { midtransTransactionId }] },
                data: { status: "PAID", paymentType: paymentMethod, midtransTransactionId, paidAt: new Date() },
              });
              if (updated.count !== 1) throw new ApiError("Status pembayaran berubah", 503);
            }
            return { outcome: "reconciliationRequired" as const, orderStatus: webOrder.status };
          }

          const claim = await tx.webOrder.updateMany({
            where: { id: webOrder.id, status: "PENDING_PAYMENT" },
            data: { status: "PAID", paymentMethod },
          });

          // Never acknowledge a lost concurrency claim as successfully processed.
          if (claim.count !== 1) throw new ApiError("Status pembayaran berubah", 503);

          const systemUserId = process.env.WEB_ORDER_SYSTEM_USER_ID;

          if (!systemUserId) {
            throw new Error("WEB_ORDER_SYSTEM_USER_ID belum dikonfigurasi");
          }

          const [systemUser, financeCategory, webChannel] = await Promise.all([
            tx.user.findUnique({
              where: { id: systemUserId },
              select: { id: true },
            }),
            tx.financeCategory.findUnique({
              where: { slug: "penjualan-website" },
              select: {
                id: true,
                type: true,
                isActive: true,
              },
            }),
            tx.purchaseChannel.findUnique({
              where: { slug: "website" },
            }),
          ]);

          if (!systemUser) {
            throw new Error("User sistem Web Order tidak ditemukan");
          }

          if (
            !financeCategory ||
            !financeCategory.isActive ||
            financeCategory.type !== TransactionType.INCOME
          ) {
            throw new Error(
              "Kategori Finance penjualan-website tidak ditemukan atau tidak valid",
            );
          }

          if (!webChannel) {
            throw new Error(
              "PurchaseChannel dengan slug website tidak ditemukan",
            );
          }

          if (!webOrder.items.length) {
            throw new Error("Web Order tidak memiliki produk");
          }

          const addressData: Record<string, any> =
            webOrder.shippingAddress &&
            typeof webOrder.shippingAddress === "object" &&
            !Array.isArray(webOrder.shippingAddress)
              ? (webOrder.shippingAddress as Record<string, any>)
              : {};

          const finalAddress =
            [
              addressData.fullAddress,
              addressData.subDistrict,
              addressData.district,
              addressData.city,
              addressData.province,
              addressData.postalCode,
              addressData.country,
            ]
              .filter(Boolean)
              .join(", ") || "-";

          const isCorporate = webOrder.profile?.accountType === "CORPORATE";

          const guestIdentityName =
            webOrder.guestName || addressData.recipient || "Guest";
          const guestIdentityPhone =
            webOrder.guestPhone || addressData.phone || "";
          const guestIdentityKey = !isCorporate
            ? buildB2CIdentityKey(guestIdentityName, guestIdentityPhone)
            : null;
          const corporateIdentityName = isCorporate
            ? webOrder.profile?.companyName
            : null;
          const corporateIdentityKey = isCorporate
            ? buildB2BIdentityKey(corporateIdentityName, guestIdentityPhone)
            : null;

          // Existing verified-account link takes priority over guest identity.
          const existingClient = webOrder.profile?.userId
            ? await tx.client.findUnique({
                where: { userId: webOrder.profile.userId },
              })
            : null;

          // CRM dedupe only; never link User accounts by unverified phone/name.
          const normalizedPhone = normalizeClientPhone(guestIdentityPhone);
          if (!normalizedPhone) {
            throw new ApiError("Nomor HP Web Order tidak valid", 400);
          }
          const matchedByPhone = await findClientByPhone(
            tx,
            guestIdentityPhone,
          );
          const expectedType = isCorporate ? ClientType.B2B : ClientType.B2C;
          if (matchedByPhone && matchedByPhone.type !== expectedType) {
            throw new ApiError(
              "Nomor HP sudah digunakan oleh Client dengan tipe berbeda",
              409,
            );
          }
          if (
            existingClient &&
            matchedByPhone &&
            matchedByPhone.id !== existingClient.id
          ) {
            throw new ApiError(
              "Nomor HP sudah digunakan oleh Client lain",
              409,
            );
          }
          const matchedB2B =
            !existingClient && isCorporate
              ? (matchedByPhone?.b2b ?? null)
              : null;
          const matchedB2C =
            !existingClient && !isCorporate
              ? (matchedByPhone?.b2c ?? null)
              : null;

          let clientIdToUse: string;

          if (existingClient) {
            clientIdToUse = existingClient.id;

            if (isCorporate) {
              await tx.clientB2B.update({
                where: { id: clientIdToUse },
                data: {
                  fullAddress: addressData.fullAddress || "-",
                },
              });
            } else {
              await tx.clientB2C.update({
                where: { id: clientIdToUse },
                data: {
                  fullAddress: addressData.fullAddress || "-",
                },
              });
            }
          } else if (matchedB2B) {
            // Reuse existing internal CRM Client; never attach User ownership.
            clientIdToUse = matchedB2B.id;
            await tx.client.update({
              where: { id: clientIdToUse },
              data: { phoneNormalized: normalizedPhone },
            });
          } else if (matchedB2C) {
            clientIdToUse = matchedB2C.id;
            await tx.client.update({
              where: { id: clientIdToUse },
              data: { phoneNormalized: normalizedPhone },
            });
          } else {
            const clientType = isCorporate ? ClientType.B2B : ClientType.B2C;

            const counterType = isCorporate
              ? "CLIENT_B2B_OFF"
              : "CLIENT_B2C_OFF";

            const sequence = await this.counterService.getNextFormattedNumber(
              tx,
              counterType,
              "",
              5,
            );

            const newClient = await tx.client.create({
              data: {
                custCode: `${isCorporate ? "B" : "C"}${sequence}`,
                type: clientType,
                status: "OFFICIAL",
                userId: webOrder.profile?.userId || undefined,
                phoneNormalized: normalizedPhone,
              },
            });

            clientIdToUse = newClient.id;

            if (isCorporate) {
              const department = await tx.department.findFirst();

              if (!department) {
                throw new Error("Department default belum tersedia");
              }

              await tx.clientB2B.create({
                data: {
                  id: clientIdToUse,
                  companyName:
                    webOrder.profile?.companyName || "Perusahaan Web",
                  departmentId: department.id,
                  identityKey: corporateIdentityKey,
                  website: "-",
                  phone: webOrder.guestPhone || addressData.phone || "-",
                  fullAddress: addressData.fullAddress || "-",
                },
              });
            } else {
              await tx.clientB2C.create({
                data: {
                  id: clientIdToUse,
                  prefix: "Mr/Ms",
                  name: guestIdentityName,
                  phone: guestIdentityPhone,
                  identityKey: guestIdentityKey,
                  fullAddress: addressData.fullAddress || "-",
                },
              });
            }
          }

          const processedOrderProducts = [];

          for (const item of webOrder.items) {
            let selectedAttributes: Record<string, string> | undefined;

            if (
              item.selectedAttributes &&
              typeof item.selectedAttributes === "object" &&
              !Array.isArray(item.selectedAttributes)
            ) {
              const mapped: Record<string, string> = {};

              for (const [attrName, attrValue] of Object.entries(
                item.selectedAttributes,
              )) {
                if (typeof attrValue !== "string") continue;

                const attribute = await lookupCheckoutAttribute(attrValue, filter =>
                  tx.productAttributeValue.findFirst({
                    where: {
                      productId: item.productId,
                      attribute: { name: attrName },
                      attributeValue: { value: filter },
                    },
                  }),
                );

                if (attribute?.attributeId) {
                  mapped[attribute.attributeId] = attribute.attributeValueId;
                }
              }

              if (Object.keys(mapped).length) {
                selectedAttributes = mapped;
              }
            }

            processedOrderProducts.push({
              productId: item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
              unitPrice: item.price,
              customization:
                item.customization === null
                  ? undefined
                  : (item.customization as Prisma.InputJsonValue),
              remarks: item.notes,
              selectedAttributes,
            });
          }

          const paidAt = new Date();
          const currencyCode = webOrder.currencyCode || "IDR";
          const method = this.mapMidtransPaymentMethod(paymentMethod);
          const amount = new Prisma.Decimal(webOrder.totalAmount);

          const createdOrder = await tx.order.create({
            data: {
              orderNumber: webOrder.orderNumber,
              dateOrder: paidAt,
              salesCategory: SalesCategory.SALES,
              clientId: clientIdToUse,
              purchaseChannelId: webChannel.id,
              shippingAddress: finalAddress,
              totalAmount: amount,
              currencyCode,
              webOrderId: webOrder.id,
              warrantyDays: 30,
              products: {
                create: processedOrderProducts,
              },
            },
            include: {
              products: true,
              client: {
                select: { custCode: true },
              },
            },
          });

          const invoiceItems = createdOrder.products.map((item) => ({
            orderProductId: item.id,
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            price: item.unitPrice,
            remarks: item.remarks,
            customization: item.customization
              ? (item.customization as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          }));

          const invoice = await tx.invoice.create({
            data: {
              orderId: createdOrder.id,
              clientId: clientIdToUse,
              userId: systemUser.id,
              totalAmount: amount,
              category: InvoiceCategory.FULL_PAYMENT,
              billingMode: InvoiceBillingMode.STANDARD,
              status: InvoiceStatus.PAID,
              method,
              paidAt,
              paymentDate: paidAt,
              items: {
                createMany: { data: invoiceItems },
              },
            },
          });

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

          const invoiceNumber = [
            "INV",
            String(invoice.id).padStart(4, "0"),
            createdOrder.client.custCode || "NOC",
            romanMonths[paidAt.getMonth()],
            paidAt.getFullYear(),
          ].join("_");

          await tx.invoice.update({
            where: { id: invoice.id },
            data: { invoiceNumber },
          });

          await tx.financeTransaction.create({
            data: {
              transactionDate: paidAt,
              type: TransactionType.INCOME,
              amount,
              referenceNumber: `MIDTRANS:${paymentAttemptId}`,
              description:
                `Pembayaran Website ${webOrder.orderNumber} - ` +
                `Invoice ${invoiceNumber} - Midtrans ${paymentMethod}`,
              method,
              currencyCode,
              createdBy: systemUser.id,
              categoryId: financeCategory.id,
            },
          });

          // =====================================================
          // GA4 PURCHASE — WEBSITE / MIDTRANS
          // =====================================================

          const purchasePayload =
            currencyCode === "IDR"
              ? buildGA4Purchase({
                  invoiceId: invoice.id,
                  orderNumber: webOrder.orderNumber,

                  amount: webOrder.subtotal,
                  shipping: webOrder.shippingCost,
                  currency: "IDR",

                  attribution: webOrder.attribution,
                  paidAt,

                  isTestTransaction:
                    process.env.MIDTRANS_IS_PRODUCTION !== "true",

                  items: webOrder.items.map((item) => ({
                    productId: item.productId,
                    variantId: item.variantId,
                    productName: item.productName,
                    quantity: item.quantity,
                    price: item.price,
                    customization: item.customization,
                  })),
                })
              : null;

          const purchaseAlreadyExists = await hasExistingGA4Purchase(tx, {
            orderId: createdOrder.id,
            orderNumber: webOrder.orderNumber,
          });

          if (purchasePayload && !purchaseAlreadyExists) {
            await tx.trackingOutbox.createMany({
              data: [
                {
                  eventKey: `${webOrder.orderNumber}:purchase`,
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
          }

          // GTR3: Meta is independent of GA4 eligibility and deduplication.
          await enqueueWebsiteMetaPurchase(tx, {
            webOrder,
            clientId: clientIdToUse,
            paidAt,
            currencyCode,
            orderIsTest: createdOrder.isTest,
          });

          const updatedAttempt = await tx.webPaymentAttempt.updateMany({
            where: {
              id: paymentAttemptId,
              webOrderId: webOrder.id,
              status: { not: "PAID" },
              OR: [{ midtransTransactionId: null }, { midtransTransactionId }],
            },
            data: {
              status: "PAID",
              paymentType: paymentMethod,
              midtransTransactionId,
              paidAt,
            },
          });

          if (updatedAttempt.count !== 1) {
            throw new Error(
              `Payment attempt ${paymentAttemptId} gagal dikonfirmasi`,
            );
          }

          let customerEmail = webOrder.guestEmail;
          let customerName =
            webOrder.guestName || addressData.recipient || "Pelanggan";

          if (!customerEmail && webOrder.profile?.userId) {
            const user = await tx.user.findUnique({
              where: { id: webOrder.profile.userId },
              select: { email: true, name: true },
            });

            if (user) {
              customerEmail = user.email;
              customerName = user.name || customerName;
            }
          }

          return {
            outcome: "processed" as const,
            email: customerEmail,
            name: customerName,
            orderNumber: webOrder.orderNumber,
            invoiceNumber,
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 30000,
        },
      );

      if (resultData.outcome === "alreadyProcessed") {
        await this.verifyPaidOrderConsistency(orderNumber, paymentAttemptId);
        return { success: true, alreadyProcessed: true };
      }
      if (resultData.outcome === "reconciliationRequired") {
        console.error("[MIDTRANS RECONCILIATION REQUIRED]", { paymentAttemptId, orderStatus: resultData.orderStatus });
        return { success: true, reconciliationRequired: true };
      }
      console.log("[MIDTRANS] Verified payment processed", { paymentAttemptId });
      if (resultData.email) {
        try {
          await this.emailService.sendOrderConfirmationEmail(
            resultData.email,
            resultData.name,
            resultData.orderNumber,
          );
        } catch {
          console.error("[MIDTRANS] Confirmation email failed", { paymentAttemptId });
        }
      }
      return { success: true };
    } catch (error) {
      console.error("[MIDTRANS] Verified payment processing failed", { paymentAttemptId });
      throw error;
    }
  }

  async createPayment(orderId: string, profileId: string | null, guestToken?: string) {
    const publicWebUrl = process.env.PUBLIC_WEB_URL?.trim();

    if (!publicWebUrl) {
      throw new ApiError("PUBLIC_WEB_URL belum dikonfigurasi", 500);
    }

    let finishUrl: string;

    try {
      const origin = new URL(publicWebUrl);
      if (
        origin.protocol !== "https:" &&
        process.env.NODE_ENV === "production"
      ) {
        throw new Error("PUBLIC_WEB_URL harus HTTPS");
      }

      finishUrl = new URL(
        `/id/order-status?id=${encodeURIComponent(orderId)}`,
        origin.origin,
      ).toString();
    } catch {
      throw new ApiError("Konfigurasi PUBLIC_WEB_URL tidak valid", 500);
    }

    const prepared = await this.prisma.$transaction(
      async (tx) => {
        const order = await tx.webOrder.findUnique({
          where: { id: orderId },
          include: {
            items: true,
            paymentAttempts: {
              orderBy: { attemptNumber: "desc" },
            },
          },
        });

        if (!order) throw new ApiError("Order tidak ditemukan", 404);
        // Authorization must happen inside the same transaction as attempt lookup,
        // before status details, existing payment tokens or any provider call.
        this.assertOrderOwner(order, profileId, guestToken);

        if (order.status !== "PENDING_PAYMENT") {
          throw new ApiError("Order tidak membutuhkan pembayaran", 400);
        }

        if (!process.env.MIDTRANS_SERVER_KEY?.trim() || !process.env.MIDTRANS_SIGNATURE_SECRET_KEY?.trim()) {
          throw new ApiError("Konfigurasi verifikasi Midtrans belum tersedia", 503);
        }
        const snapshot = paymentSnapshot(order);
        if (!snapshot) throw new ApiError("Nominal pesanan tidak konsisten. Hubungi admin.", 400);
        const { amount, itemDetails } = snapshot;

        const latest = order.paymentAttempts[0];
        if (order.paymentAttempts.some(a => a.status === "PAID")) {
          throw new ApiError("Pembayaran sudah berhasil atau perlu diperiksa", 409);
        }
        const active = order.paymentAttempts.filter(a => a.status === "CREATING" || a.status === "PENDING");
        if (active.length > 1) throw new ApiError("Beberapa sesi pembayaran perlu diperiksa admin", 409);
        if (active.length === 1) {
          const attempt = active[0];
          if (attempt.status === "CREATING") {
            throw new ApiError("Status sesi pembayaran belum pasti. Hubungi admin jika tidak berubah.", 409);
          }
          if (attempt.currencyCode !== "IDR" || storedRupiah(attempt.amount) !== amount ||
              !attempt.redirectUrl || !attempt.snapToken) {
            throw new ApiError("Sesi pembayaran belum tersedia atau nominal tidak sesuai. Hubungi admin.", 409);
          }
          return { reused: true as const, redirect_url: attempt.redirectUrl, token: attempt.snapToken, attemptId: attempt.id };
        }

        // Touch the same order inside a serializable transaction used by cancel.
        await tx.webOrder.update({
          where: { id: order.id, status: "PENDING_PAYMENT" },
          data: { updatedAt: new Date() },
        });

        const attemptNumber = (latest?.attemptNumber || 0) + 1;
        const midtransOrderId = `${order.orderNumber}_${attemptNumber}`;

        const attempt = await tx.webPaymentAttempt.create({
          data: {
            webOrderId: order.id,
            midtransOrderId,
            attemptNumber,
            status: "CREATING",
            amount,
            currencyCode: "IDR",
          },
        });

        return {
          reused: false as const,
          attemptId: attempt.id,
          parameter: {
            transaction_details: {
              order_id: midtransOrderId,
              gross_amount: amount,
            },
            item_details: itemDetails,
            customer_details: {
              first_name: order.guestName || "Customer",
              email: order.guestEmail || undefined,
              phone: order.guestPhone || undefined,
            },
            callbacks: {
              finish: finishUrl,
            },
          },
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 20000,
      },
    );

    if (prepared.reused) {
      return {
        token: prepared.token,
        redirect_url: prepared.redirect_url,
        reused: true,
      };
    }

    try {
      const transaction = await snap.createTransaction(prepared.parameter);
      if (typeof transaction.token !== "string" || !transaction.token ||
          typeof transaction.redirect_url !== "string" ||
          new URL(transaction.redirect_url).protocol !== "https:") {
        throw new Error("Invalid provider session response");
      }

      const updated = await this.prisma.webPaymentAttempt.updateMany({
        where: {
          id: prepared.attemptId,
          status: { in: ["CREATING", "PENDING"] },
          snapToken: null,
        },
        data: {
          status: "PENDING",
          redirectUrl: transaction.redirect_url,
          snapToken: transaction.token,
        },
      });

      if (updated.count !== 1) throw new Error("Status payment attempt berubah");

      const orderUpdated = await this.prisma.webOrder.updateMany({
        where: {
          id: orderId,
          status: "PENDING_PAYMENT",
        },
        data: {
          paymentUrl: transaction.redirect_url,
        },
      });

      if (orderUpdated.count !== 1) throw new Error("Status WebOrder berubah");
      return { token: transaction.token, redirect_url: transaction.redirect_url, reused: false };
    } catch {
      // SDK errors can include request headers or customer information.
      console.error("[MIDTRANS CREATE PAYMENT] Session state needs verification", { paymentAttemptId: prepared.attemptId });

      const currentAttempt = await this.prisma.webPaymentAttempt.findUnique({
        where: { id: prepared.attemptId },
        select: {
          status: true,
          redirectUrl: true,
          snapToken: true,
          webOrder: { select: { status: true } },
        },
      });

      if (currentAttempt?.status === "PAID") {
        throw new ApiError(
          "Pembayaran sudah berhasil. Periksa status pesanan.",
          409,
        );
      }

      if (
        currentAttempt?.status === "PENDING" &&
        currentAttempt.webOrder.status === "PENDING_PAYMENT" &&
        currentAttempt.redirectUrl && currentAttempt.snapToken
      ) {
        return {
          token: currentAttempt.snapToken,
          redirect_url: currentAttempt.redirectUrl,
          reused: true,
        };
      }

      console.error("[MIDTRANS RECOVERY REQUIRED]", { paymentAttemptId: prepared.attemptId });

      throw new ApiError(
        "Status pembayaran belum dapat dipastikan. " +
          "Hubungi admin untuk pemeriksaan transaksi Midtrans.",
        503,
      );
    }
  }

  private async processPaidWebOrderWithRetry(
    orderNumber: string,
    paymentMethod: string,
    paymentAttemptId: string,
    midtransTransactionId: string,
    verifiedAmount: number,
  ) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.processPaidWebOrder(
          orderNumber,
          paymentMethod,
          paymentAttemptId,
          midtransTransactionId,
          verifiedAmount,
        );
      } catch (error) {
        const isRetryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === "P2034" || error.code === "P2002");

        if (!isRetryable || attempt === maxAttempts) {
          throw error;
        }

        console.warn(
          `[MIDTRANS] Transaction conflict ${orderNumber}, retry ${attempt}/${maxAttempts}`,
        );

        await new Promise<void>((resolve) =>
          setTimeout(resolve, attempt * 150),
        );
      }
    }
    throw new ApiError("Pembayaran perlu pemeriksaan", 503);
  }

  private async verifyPaidOrderConsistency(
    orderNumber: string,
    paymentAttemptId: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { orderNumber },
      select: {
        id: true,
        orderNumber: true,
        totalAmount: true,
        invoices: {
          where: {
            status: "PAID",
            category: "FULL_PAYMENT",
          },
          select: {
            id: true,
            totalAmount: true,
          },
        },
      },
    });

    if (!order) {
      throw new Error(
        `Order Sales ${orderNumber} tidak ditemukan setelah pembayaran`,
      );
    }

    if (
      order.invoices.length !== 1 ||
      !order.invoices[0].totalAmount.equals(order.totalAmount)
    ) {
      throw new Error(`Invoice PAID untuk ${orderNumber} tidak konsisten`);
    }

    const financeTransactions = await this.prisma.financeTransaction.findMany({
      where: {
        referenceNumber: `MIDTRANS:${paymentAttemptId}`,
        type: "INCOME",
      },
      select: {
        id: true,
        amount: true,
      },
    });

    if (
      financeTransactions.length !== 1 ||
      !financeTransactions[0].amount.equals(order.totalAmount)
    ) {
      throw new Error(`Finance INCOME untuk ${orderNumber} tidak konsisten`);
    }

    return true;
  }

  async handleMidtransNotification(notificationRaw: unknown) {
    const secret = process.env.MIDTRANS_SIGNATURE_SECRET_KEY?.trim();
    if (!secret || !process.env.MIDTRANS_SERVER_KEY?.trim()) throw new ApiError("Konfigurasi verifikasi Midtrans belum tersedia", 503);
    const midtransOrderId = signedNotificationOrderId(notificationRaw, secret);
    if (!midtransOrderId) throw new ApiError("Notifikasi Midtrans tidak valid", 401);

    // Signature must pass before database/provider access. Only the signed ID
    // is used for lookup; ALL mutable status fields come from the authenticated
    // Midtrans Get Status API, never from the inbound notification or browser.
    const attempt = await this.prisma.webPaymentAttempt.findUnique({
      where: { midtransOrderId },
      include: { webOrder: { select: { id: true, orderNumber: true, status: true, totalAmount: true, currencyCode: true } } },
    });
    if (!attempt) throw new ApiError("Percobaan pembayaran tidak ditemukan", 404);
    const rawStatus = await (coreApi as any).transaction.status(midtransOrderId);
    const status = verifiedMidtransStatus(rawStatus, midtransOrderId);
    if (!status || attempt.currencyCode !== "IDR" || (attempt.webOrder.currencyCode ?? "IDR") !== "IDR" ||
        status.amount !== storedRupiah(attempt.amount) ||
        status.amount !== storedRupiah(attempt.webOrder.totalAmount) ||
        (attempt.midtransTransactionId && attempt.midtransTransactionId !== status.transactionId)) {
      console.error("[MIDTRANS RECONCILIATION REQUIRED] Provider status mismatch", { paymentAttemptId: attempt.id });
      throw new ApiError("Pembayaran perlu pemeriksaan", 503);
    }

    if (status.paid) {
      return this.processPaidWebOrderWithRetry(
        attempt.webOrder.orderNumber, status.paymentType, attempt.id, status.transactionId, status.amount,
      );
    }

    // Refund/chargeback are not automatic Finance reversals in this phase.
    // Keep PAID monotonic and route these events to manual reconciliation.
    if (["refund", "partial_refund", "chargeback", "partial_chargeback"].includes(status.status)) {
      console.error("[MIDTRANS RECONCILIATION REQUIRED] Refund/chargeback review", { paymentAttemptId: attempt.id });
      if (attempt.status !== "PAID") throw new ApiError("Pembayaran perlu pemeriksaan", 503);
      return { success: true, reconciliationRequired: true };
    }
    if (attempt.status === "PAID") return { success: true, alreadyProcessed: true };

    const pending = status.status === "pending" || (status.status === "capture" && status.fraud === "challenge");
    const statusMap = { expire: "EXPIRED", cancel: "CANCELLED", deny: "FAILED", failure: "FAILED" } as const;
    const nextStatus = pending ? "PENDING" :
      Object.prototype.hasOwnProperty.call(statusMap, status.status)
        ? statusMap[status.status as keyof typeof statusMap] : undefined;
    if (!nextStatus) {
      // Unknown/ambiguous success must not be acknowledged as a completed payment.
      console.error("[MIDTRANS RECONCILIATION REQUIRED] Unsupported or unconfirmed status", { paymentAttemptId: attempt.id });
      throw new ApiError("Pembayaran perlu pemeriksaan", 503);
    }
    const changed = await this.prisma.webPaymentAttempt.updateMany({
      where: {
        id: attempt.id,
        status: { in: ["CREATING", "PENDING"] },
        OR: [{ midtransTransactionId: null }, { midtransTransactionId: status.transactionId }],
      },
      data: { status: nextStatus, paymentType: status.paymentType, midtransTransactionId: status.transactionId },
    });
    // Never downgrade PAID or reopen a terminal attempt from a stale event.
    if (changed.count !== 1) {
      const current = await this.prisma.webPaymentAttempt.findUnique({
        where: { id: attempt.id }, select: { status: true, midtransTransactionId: true },
      });
      if (!current || (current.midtransTransactionId && current.midtransTransactionId !== status.transactionId) ||
          current.status === "CREATING" || current.status === "PENDING") {
        throw new ApiError("Status pembayaran berubah", 503);
      }
    }
    return { success: true };
  }

  public async assertOrderAccess(
    orderId: string,
    profileId: string | null,
    guestToken?: string,
  ): Promise<void> {
    const order = await this.prisma.webOrder.findUnique({
      where: {
        id: orderId,
      },
      select: {
        id: true,
        profileId: true,
        guestAccessTokenHash: true,
      },
    });

    this.assertOrderOwner(order, profileId, guestToken);
  }
}
