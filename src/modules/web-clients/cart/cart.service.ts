import { checkoutUnitRupiah, lookupCheckoutAttribute } from "../web-order/payment-integrity.helper";
import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { isAirFreight, isPositiveIntegerQuantity, minimumFromTiers, minimumOrderQuantityError, resolveMinimumOrderQuantity } from "../../../utils/minimum-order-quantity";
import { CurrencyConversionService } from "../../admin/currency/convertionCurrency.service";
import { PrismaService } from "../../prisma/prisma.service";
import { AddToCartDTO, SyncCartDTO, UpdateCartItemDTO } from "./dto/cart.dto";

@injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currencyConversion: CurrencyConversionService,
  ) {}

  // === HELPER: GET ATAU BUAT KERANJANG ===
  private async getOrCreateCart(profileId: string) {
    let cart = await this.prisma.cart.findUnique({
      where: { profileId },
    });

    if (!cart) {
      cart = await this.prisma.cart.create({
        data: { profileId },
      });
    }

    return cart;
  }

  // === 1. GET CART (DENGAN TIER & MODIFIER ATRIBUT BERBASIS NAMA TEKS) ===
  async getCart(
    profileId: string,
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    const cart = await this.getOrCreateCart(profileId);

    const rawCart = await this.prisma.cart.findUnique({
      where: { id: cart.id, profileId },
      include: {
        items: {
          where: { product: { potentialKey: null } },
          orderBy: { createdAt: "desc" },
          include: {
            product: {
              select: {
                id: true,
                name: true,
                name_en: true,
                sku: true,
                slug: true,
                basePrice: true,
                basePriceAir: true,
                images: { take: 1, orderBy: { isFeatured: "desc" } },
                materialType: true,
                weight: true,
                width: true,
                height: true,
                length: true,
                priceTiers: { orderBy: { minQuantity: "desc" } },
                category: {
                  select: {
                    id: true,
                    name_en: true,
                  },
                },
                itemCategory: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
            variant: {
              select: {
                id: true,
                productId: true,
                variantName: true,
                sku: true,
                price: true,
                priceAir: true,
                priceTiers: { orderBy: { minQuantity: "desc" } },
              },
            },
          },
        },
      },
    });

    if (!rawCart) return null;

    //  1. AMBIL NILAI KURS JIKA BUKAN IDR
    let conversionRate = 1;
    let finalCurrency = "IDR";

    const requestedCurrency = targetCurrency?.trim().toUpperCase() || "IDR";

    if (requestedCurrency !== "IDR") {
      try {
        const conversionResult = await this.currencyConversion.convertCurrency({
          fromCurrency: "IDR",
          toCurrency: requestedCurrency,
          amount: 1,
        });

        if (
          !Number.isFinite(conversionResult.rate) ||
          conversionResult.rate <= 0
        ) {
          throw new Error("Invalid exchange rate");
        }

        conversionRate = conversionResult.rate;
        finalCurrency = requestedCurrency;
      } catch (error) {
        console.error("[Cart] Currency conversion failed, using IDR:", error);

        conversionRate = 1;
        finalCurrency = "IDR";
      }
    }

    //  2. KALKULASI HARGA
    const processedItems = await Promise.all(
      rawCart.items.map(async (item) => {
        let productName = item.product.name;
        if (lang === "en") {
          productName =
            item.product.name_en || item.product.name || "Unnamed Product";
        } else {
          productName =
            item.product.name || item.product.name_en || "Produk Tanpa Nama";
        }

        // Ekstrak Customization & Freight Mode lebih awal
        let customData: any = {};
        try {
          if (item.customization) {
            customData =
              typeof item.customization === "string"
                ? JSON.parse(item.customization)
                : item.customization;
          }
        } catch (e) {
          console.error("Gagal mem-parsing customization keranjang", e);
        }

        const isAir = customData?.freightMode === "AIR";

        let calculatedPriceIdr =
          isAir && item.product.basePriceAir
            ? item.product.basePriceAir.toNumber()
            : item.product.basePrice.toNumber();

        const allProductTiers = item.product.priceTiers || [];
        const filteredProductTiers = isAir
          ? allProductTiers.filter((t: any) => t.freightMode === "AIR")
          : allProductTiers.filter(
              (t: any) => !t.freightMode || t.freightMode === "SEA",
            );
        let activeTiers: any[] =
          filteredProductTiers.length > 0
            ? filteredProductTiers
            : allProductTiers;

        // Penyesuaian Varian
        if (item.variantId && item.variant) {
          if (isAir && item.variant.priceAir) {
            calculatedPriceIdr = item.variant.priceAir.toNumber();
          } else if (item.variant.price) {
            calculatedPriceIdr = item.variant.price.toNumber();
          }

          const allVariantTiers = item.variant.priceTiers || [];
          const filteredVariantTiers = isAir
            ? allVariantTiers.filter((t: any) => t.freightMode === "AIR")
            : allVariantTiers.filter(
                (t: any) => !t.freightMode || t.freightMode === "SEA",
              );

          if (filteredVariantTiers.length > 0) {
            activeTiers = filteredVariantTiers;
          } else if (allVariantTiers.length > 0) {
            activeTiers = allVariantTiers;
          } else if (activeTiers.length > 0 && item.variant.price) {
            const vBase =
              isAir && item.product.basePriceAir
                ? item.product.basePriceAir.toNumber()
                : item.product.basePrice.toNumber();
            const diff = calculatedPriceIdr - vBase;
            activeTiers = activeTiers.map((t) => ({
              ...t,
              price: Number(t.price) + diff,
            }));
          }
        }

        // Cek Tier Berdasarkan Quantity User
        const matchedTier = activeTiers.find(
          (tier) => item.quantity >= tier.minQuantity,
        );

        if (matchedTier) {
          calculatedPriceIdr = Number(matchedTier.price);
        }

        let resolvedAttributes: any[] = [];

        //  EKSTRAKSI ATRIBUT BERBASIS NAMA TEKS (SELARAS DENGAN WEB ORDER)
        if (
          item.selectedAttributes &&
          typeof item.selectedAttributes === "object"
        ) {
          const attrEntries = Object.entries(
            item.selectedAttributes as Record<string, any>,
          );

          for (const [attrName, attrValue] of attrEntries) {
            if (!attrValue) continue;

            const dbAttrVal = await lookupCheckoutAttribute(String(attrValue), filter =>
              this.prisma.productAttributeValue.findFirst({
                where: {
                  productId: item.productId,
                  attribute: { name: { equals: attrName } },
                  attributeValue: { value: filter },
                },
                include: { attributeValue: true },
              }),
            );

            if (dbAttrVal) {
              const modifierIdr = dbAttrVal.priceModifier
                ? Number(dbAttrVal.priceModifier)
                : 0;
              calculatedPriceIdr += modifierIdr; // Ditambahkan ke Harga Dasar/Tier Per Pcs

              resolvedAttributes.push({
                name: String(attrValue),
                modifier: parseFloat((modifierIdr * conversionRate).toFixed(2)),
              });
            }
          }
        }

        customData.resolvedAttributes = resolvedAttributes;

        // F. Konversi Harga Total Unit ke Mata Uang Target
        calculatedPriceIdr = checkoutUnitRupiah(calculatedPriceIdr) ?? calculatedPriceIdr;
        const finalConvertedPrice = parseFloat(
          (calculatedPriceIdr * conversionRate).toFixed(2),
        );

        const materialTypeName =
          (item.product as any).materialType?.name || undefined;

        return {
          ...item,

          product: {
            ...item.product,
            name: productName,
          },

          price: finalConvertedPrice,
          minimumOrderQuantity:
            item.variantId && item.variant?.productId !== item.productId
              ? null
              : minimumFromTiers(activeTiers),

          // =============================
          // GTM ECOMMERCE METADATA
          // =============================
          productSku: item.product.sku ?? null,
          variantSku: item.variant?.sku ?? null,
          itemCategoryEn: item.product.category?.name_en ?? null,
          itemCategoryName: item.product.itemCategory?.name ?? null,
          trackingPriceIdr: calculatedPriceIdr,

          // =============================
          // EXISTING CART DATA
          // =============================
          materialType: materialTypeName,
          customization: customData,
          selectedAttributes: item.selectedAttributes ?? null,
          notes: item.notes ?? null,
        };
      }),
    );

    return {
      ...rawCart,
      currencyCode: finalCurrency,
      items: processedItems,
    };
  }

  // Validate a cart mutation against fresh database tiers. A cart is still
  // readable when its saved quantity becomes outdated, so the customer can fix it.
  private async assertCartMinimum(
    productId: string,
    variantId: string | null | undefined,
    quantity: unknown,
    customization: unknown,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { name: true, priceTiers: true, potentialKey: true },
    });
    if (!product || product.potentialKey) throw new ApiError("Produk tidak ditemukan.", 404);

    const variant = variantId
      ? await this.prisma.productVariant.findUnique({
          where: { id: variantId },
          select: { productId: true, variantName: true, priceTiers: true },
        })
      : null;
    if (variantId && (!variant || variant.productId !== productId)) {
      throw new ApiError("Varian tidak sesuai dengan produk yang dipilih.", 400);
    }
    const minimum = resolveMinimumOrderQuantity(
      product.priceTiers,
      variant?.priceTiers ?? [],
      isAirFreight(customization),
    );
    const name = variant?.variantName
      ? `${product.name} - ${variant.variantName}`
      : product.name;
    const error = minimumOrderQuantityError(quantity, minimum, name);
    if (error) throw new ApiError(error, 400);
  }

  // === 2. ADD TO CART ===
  async addToCart(profileId: string, data: AddToCartDTO, preserveLegacyQuantity = false) {
    if (!isPositiveIntegerQuantity(data.quantity)) {
      throw new ApiError("Jumlah produk harus berupa bilangan bulat positif.", 400);
    }
    const cart = await this.getOrCreateCart(profileId);

    // Menyamakan representasi JSON untuk keperluan
    // perbandingan item keranjang.
    const normalizeJson = (value: unknown): unknown => {
      if (value === undefined || value === null) {
        return null;
      }

      // Mendukung customization yang disimpan
      // dalam bentuk JSON string maupun object.
      if (typeof value === "string") {
        try {
          return normalizeJson(JSON.parse(value));
        } catch {
          return value;
        }
      }

      if (Array.isArray(value)) {
        return value.map(normalizeJson);
      }

      if (typeof value === "object") {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, entry]) => entry !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, entry]) => [key, normalizeJson(entry)]),
        );
      }

      return value;
    };

    const getIdentity = (item: {
      productId: string;
      variantId?: string | null;
      selectedAttributes?: unknown;
      customization?: unknown;
      notes?: string | null;
    }) => {
      return JSON.stringify({
        productId: item.productId,
        variantId: item.variantId || null,
        selectedAttributes: normalizeJson(item.selectedAttributes),
        customization: normalizeJson(item.customization),
        notes: item.notes || null,
      });
    };

    const incomingIdentity = getIdentity({
      productId: data.productId,
      variantId: data.variantId,
      selectedAttributes: data.selectedAttributes,
      customization: data.customization,
      notes: data.notes,
    });

    // Cari kandidat dengan produk dan varian sama.
    // Jangan langsung anggap semua kandidat identik.
    const candidates = await this.prisma.cartItem.findMany({
      where: {
        cartId: cart.id,
        productId: data.productId,
        variantId: data.variantId || null,
      },
    });

    const existingItem = candidates.find((item) => {
      const existingIdentity = getIdentity({
        productId: item.productId,
        variantId: item.variantId,
        selectedAttributes: item.selectedAttributes,
        customization: item.customization,
        notes: item.notes,
      });

      return existingIdentity === incomingIdentity;
    });

    // Only guest-cart synchronization may preserve a legacy below-MOQ row
    // as a draft. Checkout always revalidates, and the user can repair it.
    if (preserveLegacyQuantity) {
      const product = await this.prisma.product.findUnique({ where: { id: data.productId }, select: { potentialKey: true } });
      if (!product || product.potentialKey) throw new ApiError("Produk tidak ditemukan.", 404);
    }
    if (!preserveLegacyQuantity) {
      await this.assertCartMinimum(
        data.productId,
        data.variantId,
        (existingItem?.quantity ?? 0) + data.quantity,
        data.customization,
      );
    }

    if (existingItem) {
      // Konfigurasi benar-benar sama:
      // hanya tambah quantity, jangan timpa logo.
      return this.prisma.cartItem.update({
        where: {
          id: existingItem.id,
          cartId: cart.id,
        },
        data: {
          quantity: {
            increment: data.quantity,
          },
        },
      });
    }

    // Logo/atribut/catatan berbeda:
    // buat item baru.
    return this.prisma.cartItem.create({
      data: {
        cartId: cart.id,
        productId: data.productId,
        variantId: data.variantId || null,
        quantity: data.quantity,
        customization: data.customization || null,
        selectedAttributes: data.selectedAttributes || null,
        notes: data.notes || null,
      },
    });
  }

  // === 3. SYNC GUEST CART ===
  async syncGuestCart(
    profileId: string,
    data: SyncCartDTO,
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    // Sinkronisasi berurutan untuk mencegah
    // dua item guest cart diproses bersamaan
    // terhadap kondisi cart yang sama.
    for (const item of data.items) {
      await this.addToCart(profileId, item, true);
    }

    return this.getCart(profileId, targetCurrency, lang);
  }

  // === 4. HITUNG KERANJANG GUEST SECARA OFFLINE ===
  async calculateGuestCartOffline(
    items: any[],
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    // ============================================
    // CURRENCY CONVERSION - GUEST CART
    // ============================================

    let conversionRate = 1;
    let finalCurrency = "IDR";

    const requestedCurrency = targetCurrency?.trim().toUpperCase() || "IDR";

    if (requestedCurrency !== "IDR") {
      try {
        const conversionResult = await this.currencyConversion.convertCurrency({
          fromCurrency: "IDR",
          toCurrency: requestedCurrency,
          amount: 1,
        });

        if (
          !Number.isFinite(conversionResult.rate) ||
          conversionResult.rate <= 0
        ) {
          throw new Error("Invalid exchange rate");
        }

        conversionRate = conversionResult.rate;
        finalCurrency = requestedCurrency;
      } catch (error) {
        console.error("[GuestCart] Currency conversion failed:", error);

        conversionRate = 1;
        finalCurrency = "IDR";
      }
    }

    const processedItems = await Promise.all(
      items.map(async (item) => {
        const dbProduct = await this.prisma.product.findUnique({
          where: { id: item.productId },

          include: {
            images: {
              take: 1,
            },

            materialType: true,

            category: {
              select: {
                id: true,
                name_en: true,
              },
            },

            itemCategory: {
              select: {
                id: true,
                name: true,
              },
            },

            priceTiers: {
              orderBy: {
                minQuantity: "desc",
              },
            },
          },
        });

        if (!dbProduct || dbProduct.potentialKey) return null;

        let productName = dbProduct.name;
        if (lang === "en") {
          productName = dbProduct.name_en || dbProduct.name;
        }

        let customData: any = item.customization ?? null;

        if (typeof customData === "string") {
          try {
            customData = JSON.parse(customData);
          } catch (error) {
            console.warn("[GuestCart] Customization is not valid JSON:", error);
          }
        }

        const isAir = customData?.freightMode === "AIR";

        let calculatedPriceIdr =
          isAir && dbProduct.basePriceAir
            ? dbProduct.basePriceAir.toNumber()
            : dbProduct.basePrice.toNumber();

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

        let variantSku: string | null = null;
        let validVariant = !item.variantId;
        if (item.variantId) {
          const dbVariant = await this.prisma.productVariant.findUnique({
            where: { id: item.variantId },
            include: { priceTiers: { orderBy: { minQuantity: "desc" } } },
          });

          variantSku = dbVariant?.sku ?? null;
          validVariant = dbVariant?.productId === item.productId;

          if (isAir && dbVariant?.priceAir) {
            calculatedPriceIdr = dbVariant.priceAir.toNumber();
          } else if (dbVariant?.price) {
            calculatedPriceIdr = dbVariant.price.toNumber();
          }

          const allVariantTiers = dbVariant?.priceTiers || [];
          const filteredVariantTiers = isAir
            ? allVariantTiers.filter((t: any) => t.freightMode === "AIR")
            : allVariantTiers.filter(
                (t: any) => !t.freightMode || t.freightMode === "SEA",
              );

          if (filteredVariantTiers.length > 0) {
            activeTiers = filteredVariantTiers;
          } else if (allVariantTiers.length > 0) {
            activeTiers = allVariantTiers;
          } else if (activeTiers.length > 0 && dbVariant?.price) {
            const vBase =
              isAir && dbProduct.basePriceAir
                ? dbProduct.basePriceAir.toNumber()
                : dbProduct.basePrice.toNumber();
            const diff = calculatedPriceIdr - vBase;
            activeTiers = activeTiers.map((t) => ({
              ...t,
              price: Number(t.price) + diff,
            }));
          }
        }

        const matchedTier = activeTiers.find(
          (tier) => item.quantity >= tier.minQuantity,
        );

        if (matchedTier) {
          calculatedPriceIdr = Number(matchedTier.price);
        }

        //  Tambahkan Price Modifier Berdasarkan Nama Teks Attribute untuk Guest
        if (
          item.selectedAttributes &&
          typeof item.selectedAttributes === "object"
        ) {
          const attrEntries = Object.entries(
            item.selectedAttributes as Record<string, any>,
          );

          for (const [attrName, attrValue] of attrEntries) {
            if (!attrValue) continue;

            const dbAttrVal = await lookupCheckoutAttribute(String(attrValue), filter =>
              this.prisma.productAttributeValue.findFirst({
                where: {
                  productId: item.productId,
                  attribute: { name: { equals: attrName } },
                  attributeValue: { value: filter },
                },
              }),
            );

            if (dbAttrVal) {
              calculatedPriceIdr += dbAttrVal.priceModifier
                ? Number(dbAttrVal.priceModifier)
                : 0;
            }
          }
        }

        calculatedPriceIdr = checkoutUnitRupiah(calculatedPriceIdr) ?? calculatedPriceIdr;
        const finalConvertedPrice = parseFloat(
          (calculatedPriceIdr * conversionRate).toFixed(2),
        );

        const dimParts = [
          dbProduct.length,
          dbProduct.width,
          dbProduct.height,
        ].filter((v) => v != null);

        const materialTypeName =
          (dbProduct as any).materialType?.name || undefined;

        return {
          id: item.id,
          productId: item.productId,
          variantId: item.variantId ?? null,
          name: productName,
          price: finalConvertedPrice,
          quantity: item.quantity,
          minimumOrderQuantity: validVariant ? minimumFromTiers(activeTiers) : null,

          // GTM Ecommerce Metadata
          productSku: dbProduct.sku ?? null,
          variantSku,
          itemCategoryEn: dbProduct.category?.name_en ?? null,
          itemCategoryName: dbProduct.itemCategory?.name ?? null,
          trackingPriceIdr: calculatedPriceIdr,

          // Existing Cart Data
          image:
            dbProduct.images?.[0]?.url || "/images/products/demo-products.png",
          materialType: materialTypeName,
          dimensions:
            dimParts.length > 0 ? `${dimParts.join(" x ")} cm` : undefined,
          weight: dbProduct.weight ? `${dbProduct.weight} gram` : undefined,

          // Pertahankan identitas konfigurasi
          customization: customData,
          selectedAttributes: item.selectedAttributes ?? null,
          notes: item.notes ?? null,
        };
      }),
    );

    return {
      currencyCode: finalCurrency,
      items: processedItems.filter((i) => i !== null),
    };
  }

  // === 5. UPDATE CART ITEM ===
  async updateCartItem(
    profileId: string,
    cartItemId: string,
    data: UpdateCartItemDTO,
  ) {
    const cart = await this.getOrCreateCart(profileId);

    const existingItem = await this.prisma.cartItem.findFirst({
      where: { id: cartItemId, cartId: cart.id },
    });

    if (!existingItem) {
      throw new ApiError("Cart item not found or unauthorized", 404);
    }

    await this.assertCartMinimum(
      existingItem.productId,
      existingItem.variantId,
      data.quantity !== undefined ? data.quantity : existingItem.quantity,
      data.customization !== undefined ? data.customization : existingItem.customization,
    );

    return this.prisma.cartItem.update({
      where: { id: cartItemId, cartId: cart.id },
      data: {
        quantity:
          data.quantity !== undefined ? data.quantity : existingItem.quantity,
        customization:
          data.customization !== undefined
            ? data.customization
            : existingItem.customization,
        selectedAttributes:
          data.selectedAttributes !== undefined
            ? data.selectedAttributes
            : existingItem.selectedAttributes,
        notes: data.notes !== undefined ? data.notes : existingItem.notes,
      },
    });
  }

  // === 6. REMOVE FROM CART ===
  async removeCartItem(profileId: string, cartItemId: string) {
    const cart = await this.getOrCreateCart(profileId);

    const existingItem = await this.prisma.cartItem.findFirst({
      where: { id: cartItemId, cartId: cart.id },
    });

    if (!existingItem) {
      throw new ApiError("Cart item not found or unauthorized", 404);
    }

    return this.prisma.cartItem.delete({
      where: { id: cartItemId, cartId: cart.id },
    });
  }

  // === 7. CLEAR CART ===
  async clearCart(profileId: string) {
    const cart = await this.getOrCreateCart(profileId);

    return this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id },
    });
  }
}
