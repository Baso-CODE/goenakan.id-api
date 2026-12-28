import * as ExcelJS from "exceljs";
import { injectable } from "tsyringe";
import { ApiError } from "../../../../utils/api-error";
import { translateWithDeepL } from "../../../../utils/deepl-translate";
import { SlugService } from "../../../../utils/genereateSlug";
import { resolveMinimumOrderQuantity } from "../../../../utils/minimum-order-quantity";
import { CloudinaryService } from "../../../cloudinary/cloudinary.service";
import { PaginationService } from "../../../pagination/pagination.service";
import { PrismaService } from "../../../prisma/prisma.service";
import { CurrencyConversionService } from "../../currency/convertionCurrency.service";
import { resolveMediaSelection } from "../../media-library/media-selection";
import { BatchPriceModifierDTO } from "./dto/batchPriceModifier.dto";
import { CreatePriceTierDTO, CreateProductDTO } from "./dto/createProduct.dto";
import { ProductSeoDTO } from "./dto/productSEO.dto";
import { UpdateProductAttributesDTO } from "./dto/updateAttributes.dto";
import { UpdateProductCoreDTO } from "./dto/updateProduct.dto";
import { UpdateProductImageDTO } from "./dto/updateProductImage.dto";
import { UpdateProductVideoDTO } from "./dto/updateProductVideo.dto";
import {
  UpdateProductVariantFiles,
  UpdateProductVariantsDTO,
} from "./dto/updateVariantsProduct.dto";
import {
  combinationKey,
  prepareCreateMedia,
  prepareVariantUpdateMedia,
} from "./product-media-selection";
import {
  buildProductTrackingFields,
  firstTrackingVariantQuery,
  resolveProductTrackingPriceIdr,
  trackingVariantOrderBy,
} from "./product-tracking.helper";
export interface ProductExportQuery {
  startDate?: string;
  endDate?: string;
  search?: string;
  categoryId?: string;
  isCustom?: "true" | "false" | "ALL";
}
interface ProductFiles {
  images?: Express.Multer.File[];
  videos?: Express.Multer.File[];
  variantImages?: {
    [variantIndex: number]: Express.Multer.File[];
  };
}

@injectable()
export class ProductService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly pagination: PaginationService,
    private readonly slug: SlugService,
    private readonly currencyConversion: CurrencyConversionService,
  ) {}

  private cartesianProduct(arr: string[][]): string[][] {
    return arr.reduce(
      (acc, curr) => acc.flatMap((a) => curr.map((b) => [...a, b])),
      [[]] as string[][],
    );
  }

  // === CREATE PRODUCT ===
  async createProduct(data: CreateProductDTO, files: ProductFiles) {
    const slug = this.slug.create(data.name);

    const existing = await this.prisma.product.findFirst({
      where: { OR: [{ slug: slug }, { sku: data.sku }] },
    });

    if (existing) {
      throw new ApiError(
        "Product with this name/slug or SKU already exists",
        400,
      );
    }

    let itemNameString: string | null = null;
    if (data.itemNameId) {
      const itemNameData = await this.prisma.itemName.findUnique({
        where: { id: data.itemNameId },
        include: { itemCategory: true },
      });

      if (!itemNameData) {
        throw new ApiError("Item Name yang dipilih tidak ditemukan", 404);
      }
      itemNameString = itemNameData.name;
    }

    // ==========================================
    // PRODUCT ENGLISH TITLE - DEEPL
    // Prioritas:
    // 1. Input manual
    // 2. DeepL API
    // ==========================================

    let translatedNameEn: string | null = null;

    const manualEnglishTitle =
      typeof data.name_en === "string" ? data.name_en.trim() : "";

    if (manualEnglishTitle) {
      translatedNameEn = manualEnglishTitle;
    } else if (data.name?.trim()) {
      try {
        translatedNameEn = await translateWithDeepL(data.name.trim());
      } catch (error) {
        console.error("❌ DeepL gagal menerjemahkan nama produk:", error);

        translatedNameEn = null;
      }
    }

    // if (data.description) {
    //   translatedDescEn = await this.translateProductDescription(
    //     data.description,
    //   );
    // }

    // --- Helper untuk Validasi Price Tiers (Bisa dipakai ulang) ---
    const validateTiers = (tiers: CreatePriceTierDTO[], context: string) => {
      const sortedTiers = tiers.sort((a, b) => a.minQuantity - b.minQuantity);
      for (let i = 0; i < sortedTiers.length; i++) {
        const current = sortedTiers[i];
        const next = sortedTiers[i + 1];

        if (current.maxQuantity && current.minQuantity > current.maxQuantity) {
          throw new ApiError(
            `Invalid tier range in ${context}: ${current.minQuantity} - ${current.maxQuantity}`,
            400,
          );
        }

        if (
          next &&
          current.maxQuantity &&
          next.minQuantity <= current.maxQuantity
        ) {
          throw new ApiError(
            `Price tiers overlap in ${context} between range ending at ${current.maxQuantity} and starting at ${next.minQuantity}`,
            400,
          );
        }
      }
    };

    // --- Validasi Price Tiers Produk Utama ---
    if (data.priceTiers && data.priceTiers.length > 0) {
      validateTiers(data.priceTiers, "Base Product");
    }

    // --- Validasi Price Tiers untuk setiap Varian ---
    if (data.variantImagesMetadata && data.variantImagesMetadata.length > 0) {
      data.variantImagesMetadata.forEach((meta) => {
        if (meta.priceTiers && meta.priceTiers.length > 0) {
          validateTiers(meta.priceTiers, `Variant Index ${meta.variantIndex}`);
        }
      });
    }

    // ==========================================
    // PRODUCT DESCRIPTION - DEEPL
    // ==========================================

    let translatedDescriptionEn: string | null = null;

    if (data.description?.trim()) {
      try {
        translatedDescriptionEn = await translateWithDeepL(
          data.description,
          true,
        );
      } catch (error) {
        console.error("❌ DeepL gagal menerjemahkan deskripsi produk:", error);

        translatedDescriptionEn = null;
      }
    }
    // ===============================================

    const {
      attributes = [],
      priceTiers = [],
      imagesMetadata = [],
      videosMetadata = [],
      tagIds = [],
      variantImagesMetadata = [],
      createdAttributeIds = [],
    } = data;

    const preparedMedia = await prepareCreateMedia(this.prisma, data, files);

    let uploadedImages: {
      url: string;
      publicId: string;
      isFeatured: boolean;
      altText: string;
    }[] = [];

    const uploadedVideos = videosMetadata.map((meta) => ({
      url: meta.url,
      publicId: meta.publicId || `fe_upload_${Date.now()}_${Math.random()}`,
      title: meta.title || data.name || "Product Video",
      isFeatured: meta.isFeatured || false,
      altText: meta.altText || data.name || "Product Video",
    }));

    // ============ MEDIA UPLOAD (IMAGE ONLY) ============
    try {
      if (preparedMedia.gallery) {
        for (const entry of preparedMedia.gallery) {
          const upload = entry.asset
            ? { secure_url: entry.asset.url, public_id: entry.asset.publicId }
            : entry.file
              ? await this.cloudinary.upload(entry.file, {
                  folder: "products",
                  resource_type: "image",
                })
              : {
                  secure_url: entry.meta.url!,
                  public_id:
                    entry.meta.publicId ||
                    `fe_link_${Date.now()}_${Math.random()}`,
                };
          uploadedImages.push({
            url: upload.secure_url,
            publicId: upload.public_id,
            isFeatured: entry.meta.isFeatured || false,
            altText: entry.meta.altText || data.name || "Product Image",
          });
        }
      } else {
        if (imagesMetadata && imagesMetadata.length > 0) {
          for (const meta of imagesMetadata) {
            if (meta.url) {
              uploadedImages.push({
                url: meta.url,
                publicId:
                  meta.publicId || `fe_link_${Date.now()}_${Math.random()}`,
                isFeatured: meta.isFeatured || false,
                altText: meta.altText || data.name || "Product Image",
              });
            }
          }
        }

        if (files.images) {
          const fileMetadataList = (imagesMetadata || []).filter((m) => !m.url);
          for (let i = 0; i < files.images.length; i++) {
            const file = files.images[i];
            const metadata = fileMetadataList[i] || {};

            const uploadResult = await this.cloudinary.upload(file, {
              folder: "products",
              resource_type: "image",
            });

            uploadedImages.push({
              url: uploadResult.secure_url,
              publicId: uploadResult.public_id,
              isFeatured: metadata.isFeatured || false,
              altText: metadata.altText || data.name || "Product Image",
            });
          }
        }
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("Failed to upload image files to Cloudinary", 500);
    }

    const isProductActive =
      data.isActive !== undefined
        ? typeof data.isActive === "string"
          ? data.isActive === "true"
          : Boolean(data.isActive)
        : true;

    if (isProductActive) {
      if (data.categoryId) {
        const cat = await this.prisma.productCategory.findUnique({
          where: { id: data.categoryId },
          select: { isActive: true, name_id: true },
        });
        if (cat && !cat.isActive) {
          throw new ApiError(
            `Kategori "${cat.name_id}" sedang nonaktif. Tidak dapat membuat produk aktif menggunakan kategori yang nonaktif.`,
            400,
          );
        }
      }
      if (data.itemCategoryId) {
        const ic = await this.prisma.itemCategory.findUnique({
          where: { id: data.itemCategoryId },
          select: { isActive: true, name: true },
        });
        if (ic && !ic.isActive) {
          throw new ApiError(
            `Item category "${ic.name}" sedang nonaktif. Tidak dapat membuat produk aktif menggunakan item category yang nonaktif.`,
            400,
          );
        }
      }
      if (data.itemNameId) {
        const iname = await this.prisma.itemName.findUnique({
          where: { id: data.itemNameId },
          select: { isActive: true, name: true },
        });
        if (iname && !iname.isActive) {
          throw new ApiError(
            `Item name "${iname.name}" sedang nonaktif. Tidak dapat membuat produk aktif menggunakan item name yang nonaktif.`,
            400,
          );
        }
      }
      if (data.materialTypeId) {
        const mat = await this.prisma.materialType.findUnique({
          where: { id: data.materialTypeId },
          select: { isActive: true, name: true },
        });
        if (mat && !mat.isActive) {
          throw new ApiError(
            `Material "${mat.name}" sedang nonaktif. Tidak dapat membuat produk aktif menggunakan material yang nonaktif.`,
            400,
          );
        }
      }
    }

    try {
      const newProduct = await this.prisma.$transaction(async (tx) => {
        const createdVariantIds = new Map<string, string>();
        // 1. CREATE PRODUCT
        const product = await tx.product.create({
          data: {
            name: data.name,
            name_en: translatedNameEn,
            sku: data.sku,
            description: data.description,
            description_en: translatedDescriptionEn,
            basePrice: data.basePrice,
            foreignPrice:
              data.foreignPrice !== undefined && data.foreignPrice !== null
                ? data.foreignPrice.toString()
                : null,
            currencyCode: data.currencyCode || "IDR",
            exchangeRate:
              data.exchangeRate !== undefined && data.exchangeRate !== null
                ? data.exchangeRate.toString()
                : null,
            additionalFee:
              data.additionalFee !== undefined && data.additionalFee !== null
                ? data.additionalFee.toString()
                : null,
            isCustom: data.isCustom,
            isSample: data.isSample || false,
            isMadeByOrder: data.isMadeByOrder || false,
            isActive:
              data.isActive !== undefined
                ? typeof data.isActive === "string"
                  ? data.isActive === "true"
                  : Boolean(data.isActive)
                : true,
            materialTypeId: data.materialTypeId,
            stock: !data.isCustom ? data.stock || 0 : 0,
            weight: data.weight,
            width: data.width,
            height: data.height,
            length: data.length,
            categoryId: data.categoryId,
            itemCategoryId: data.itemCategoryId,
            itemNameId: data.itemNameId,
            slug,
            mockupAreaX:
              data.mockupAreaX !== undefined ? data.mockupAreaX : null,
            mockupAreaY:
              data.mockupAreaY !== undefined ? data.mockupAreaY : null,
            mockupAreaWidth:
              data.mockupAreaWidth !== undefined ? data.mockupAreaWidth : null,
            mockupAreaHeight:
              data.mockupAreaHeight !== undefined
                ? data.mockupAreaHeight
                : null,
            colorMockupTrigger: data.colorMockupTrigger || "NONE",
            tags:
              tagIds.length > 0
                ? { connect: tagIds.map((id) => ({ id })) }
                : undefined,
            priceTiers:
              priceTiers.length > 0
                ? {
                    createMany: {
                      data: priceTiers.map((tier) => ({
                        minQuantity: tier.minQuantity,
                        maxQuantity: tier.maxQuantity ?? null,
                        price: tier.price.toString(),
                      })),
                    },
                  }
                : undefined,
          },
        });

        // 2. INSERT PRODUCT ATTRIBUTE VALUES
        if (attributes.length > 0) {
          const productAttributeValueData: {
            productId: string;
            attributeValueId: string;
            attributeId: string;
            priceModifier: number;
            weight: number | null;
            width: number | null;
            height: number | null;
            length: number | null;
          }[] = [];

          for (const attr of attributes) {
            for (const valueId of attr.valueIds) {
              const modifier =
                attr.priceModifiers?.[valueId] !== undefined
                  ? Number(attr.priceModifiers[valueId])
                  : 0;
              const weightVal =
                attr.weights?.[valueId] !== undefined &&
                attr.weights[valueId] !== null
                  ? Number(attr.weights[valueId])
                  : null;
              const widthVal =
                attr.widths?.[valueId] !== undefined &&
                attr.widths[valueId] !== null
                  ? Number(attr.widths[valueId])
                  : null;
              const heightVal =
                attr.heights?.[valueId] !== undefined &&
                attr.heights[valueId] !== null
                  ? Number(attr.heights[valueId])
                  : null;
              const lengthVal =
                attr.lengths?.[valueId] !== undefined &&
                attr.lengths[valueId] !== null
                  ? Number(attr.lengths[valueId])
                  : null;

              productAttributeValueData.push({
                productId: product.id,
                attributeValueId: valueId,
                attributeId: attr.attributeId,
                priceModifier: modifier,
                weight: weightVal,
                width: widthVal,
                height: heightVal,
                length: lengthVal,
              });
            }
          }

          await tx.productAttributeValue.createMany({
            data: productAttributeValueData,
            skipDuplicates: true,
          });
        }

        // 2.5 UPDATE PRODUCT ID FOR NEWLY CREATED ATTRIBUTES
        if (createdAttributeIds && createdAttributeIds.length > 0) {
          await tx.attribute.updateMany({
            where: { id: { in: createdAttributeIds } },
            data: { productId: product.id },
          });
        }

        // 3. AUTO GENERATE VARIANTS
        if (attributes.length > 0) {
          const allAttributeValues = await this.prisma.attributeValue.findMany({
            where: {
              id: { in: attributes.flatMap((attr) => attr.valueIds) },
            },
            include: { attribute: true },
          });

          const variantGeneratingAttributes = attributes.filter(
            (attr) => attr.isVariantGenerator !== false,
          );
          const listOfValueGroups = variantGeneratingAttributes.map(
            (attr) => attr.valueIds,
          );
          const combinations = this.cartesianProduct(listOfValueGroups);

          const variantCreates = combinations.map((combination, index) => {
            const variantSku = `${data.sku}-VAR-${index + 1}`;

            const variantNameParts = combination
              .map((valueId) => {
                const val = allAttributeValues.find((x) => x.id === valueId);
                if (val && val.attribute) {
                  return `${val.attribute.name}: ${val.value}`;
                }
                return "";
              })
              .filter(Boolean);

            const variantName = variantNameParts.join(" • ");
            const meta = variantImagesMetadata.find(
              (m) => m.variantIndex === index,
            );
            const variantPrice = meta?.price
              ? meta.price.toString()
              : data.basePrice.toString();

            return {
              sku: variantSku,
              variantName,
              productId: product.id,
              price: variantPrice,
              stock: data.isCustom ? meta?.stock || 0 : 0,
              description: meta?.description ?? null,
              weight: meta?.weight ?? null,
              width: meta?.width ?? null,
              height: meta?.height ?? null,
              length: meta?.length ?? null,
              attributeValues: {
                createMany: {
                  data: combination.map((valueId) => ({
                    attributeValueId: valueId,
                  })),
                },
              },
              priceTiers:
                meta?.priceTiers && meta.priceTiers.length > 0
                  ? {
                      createMany: {
                        data: meta.priceTiers.map((tier) => ({
                          minQuantity: tier.minQuantity,
                          maxQuantity: tier.maxQuantity ?? null,
                          price: tier.price.toString(),
                        })),
                      },
                    }
                  : undefined,
            };
          });

          for (const variant of variantCreates) {
            const createdVariant = await tx.productVariant.create({
              data: variant,
            });
            createdVariantIds.set(
              combinationKey(
                variant.attributeValues.createMany.data.map(
                  (entry) => entry.attributeValueId,
                ),
              ),
              createdVariant.id,
            );
          }
        }

        // 4. UPLOAD VARIANT IMAGES
        if (preparedMedia.variants) {
          // Match actual combinations rather than timestamps or list positions.
          for (const entry of preparedMedia.variants) {
            if (
              !createdVariantIds.has(
                combinationKey(entry.meta.attributeValueIds),
              )
            )
              throw new ApiError(
                "Image references a variant that was not created",
                400,
              );
          }
          for (const entry of preparedMedia.variants) {
            const variantId = createdVariantIds.get(
              combinationKey(entry.meta.attributeValueIds),
            );
            if (!variantId)
              throw new ApiError(
                "Image references a variant that was not created",
                400,
              );
            const uploaded = entry.asset
              ? { secure_url: entry.asset.url, public_id: entry.asset.publicId }
              : await this.cloudinary.upload(entry.file!, {
                  folder: "products/variants",
                  resource_type: "image",
                });
            await tx.productVariantImage.create({
              data: {
                variantId,
                url: uploaded.secure_url,
                publicId: uploaded.public_id,
                isFeatured: entry.meta.isFeatured === true,
                altText: entry.meta.altText || "",
              },
            });
          }
        } else if (files.variantImages && variantImagesMetadata.length > 0) {
          const variants = await tx.productVariant.findMany({
            where: { productId: product.id },
            orderBy: { createdAt: "asc" },
          });

          for (const variantMeta of variantImagesMetadata) {
            const variantIndex = variantMeta.variantIndex;
            const variant = variants[variantIndex];
            if (!variant) continue;

            const filesForVariant = files.variantImages[variantIndex] || [];
            if (filesForVariant.length === 0) continue;

            const uploadedVariantImages = [];

            for (const file of filesForVariant) {
              const uploaded = await this.cloudinary.upload(file, {
                folder: "products/variants",
                resource_type: "image",
              });

              uploadedVariantImages.push({
                variantId: variant.id,
                url: uploaded.secure_url,
                publicId: uploaded.public_id,
                isFeatured: variantMeta.isFeatured ?? false,
                altText: variantMeta.altText ?? "",
              });
            }

            if (uploadedVariantImages.length > 0) {
              await tx.productVariantImage.createMany({
                data: uploadedVariantImages,
              });
            }
          }
        }

        if (uploadedImages.length > 0) {
          await tx.productImage.createMany({
            data: uploadedImages.map((img, index) => ({
              ...img,
              productId: product.id,
              sortOrder: index,
            })),
          });
        }

        if (uploadedVideos.length > 0) {
          await tx.productVideo.createMany({
            data: uploadedVideos.map((video, index) => ({
              ...video,
              productId: product.id,
              sortOrder: index,
            })),
          });
        }

        return product;
      });

      return this.getProductById(newProduct.id);
    } catch (dbError) {
      console.error("🔥 RAW PRISMA ERROR 🔥", dbError);
      if (dbError instanceof ApiError) throw dbError;
      throw new ApiError(
        "Database error occurred while creating product. Please check the backend console for details.",
        500,
      );
    }
  }

  // ====================================================================
  // UPDATE PRODUCT CORE
  // ====================================================================
  async updateProductCore(id: string, data: UpdateProductCoreDTO) {
    const existing = await this.prisma.product.findUnique({
      where: { id },
      include: { itemName: true },
    });
    if (!existing || existing.potentialKey)
      throw new ApiError("Product not found", 404);

    const { tagIds, ...productCore } = data;

    const slug = existing.slug;

    const or: any[] = [{ slug }];
    if (data.sku) or.push({ sku: data.sku });

    if (or.length > 0) {
      const duplicate = await this.prisma.product.findFirst({
        where: {
          OR: or,
          id: { not: id },
        },
      });

      if (duplicate) {
        throw new ApiError(
          "Product with this name/slug or SKU already exists",
          400,
        );
      }
    }

    // ===================================================
    // ENGLISH PRODUCT TITLE & DESCRIPTION
    // ===================================================

    // ===================================================
    // ENGLISH PRODUCT TITLE - SMART DEEPL TRANSLATION
    // ===================================================

    let translatedNameEn: string | null | undefined = undefined;
    let translatedDescEn: string | null | undefined = undefined;

    const effectiveName = data.name !== undefined ? data.name : existing.name;

    const nameChanged = data.name !== undefined && data.name !== existing.name;

    const hasEnglishTitleInput = data.name_en !== undefined;

    const manualEnglishTitle =
      typeof data.name_en === "string" ? data.name_en.trim() : "";

    const existingEnglishTitle = existing.name_en?.trim() || "";

    const effectiveItemNameId =
      data.itemNameId !== undefined ? data.itemNameId : existing.itemNameId;

    const cachedItemName =
      data.itemNameId === undefined || data.itemNameId === existing.itemNameId
        ? existing.itemName?.name
        : undefined;

    // Jika admin benar-benar mengubah nama Inggris,
    // gunakan nilai manual.
    const englishTitleManuallyChanged =
      Boolean(manualEnglishTitle) &&
      manualEnglishTitle !== existingEnglishTitle;

    if (englishTitleManuallyChanged) {
      translatedNameEn = manualEnglishTitle;
    } else {
      const shouldTranslate =
        Boolean(effectiveName?.trim()) &&
        (nameChanged ||
          (hasEnglishTitleInput && !manualEnglishTitle) ||
          !existingEnglishTitle);

      if (shouldTranslate) {
        const translated = await this.translateProductNameWithItemName(
          effectiveName,
          effectiveItemNameId,
          cachedItemName,
        );

        if (translated) {
          translatedNameEn = translated;
        }
      }
    }

    // ===================================================
    // PRODUCT DESCRIPTION - DEEPL TRANSLATION
    // ===================================================

    const effectiveDesc =
      data.description !== undefined ? data.description : existing.description;

    const isDescChanged =
      data.description !== undefined &&
      data.description !== existing.description;

    // Jika deskripsi Indonesia berubah.
    if (isDescChanged) {
      if (!effectiveDesc?.trim()) {
        // Jika deskripsi dikosongkan,
        // kosongkan juga terjemahan Inggris.
        translatedDescEn = null;
      } else {
        const translated =
          await this.translateProductDescription(effectiveDesc);

        if (translated) {
          translatedDescEn = translated;
        }
      }
    }

    const updateData: any = {
      slug,
      materialTypeId:
        data.materialTypeId !== undefined
          ? data.materialTypeId
          : existing.materialTypeId,
    };

    // ===================================================
    // UPDATE PRODUCT NAME
    // Prioritaskan English Title manual.
    // Jika tidak tersedia, gunakan hasil auto-translate.
    // ===================================================

    if (data.name !== undefined) {
      updateData.name = data.name;
    }

    if (translatedNameEn !== undefined) {
      updateData.name_en = translatedNameEn;
    }
    // ====================================================================
    //  UPDATE & TRANSLATE DESCRIPTION
    // ====================================================================
    if (data.description !== undefined) {
      updateData.description = data.description;
    }
    if (translatedDescEn !== undefined) {
      updateData.description_en = translatedDescEn;
    }
    // ====================================================================

    if (data.sku !== undefined) updateData.sku = data.sku;
    if (data.basePrice !== undefined) updateData.basePrice = data.basePrice;

    if (data.isCustom !== undefined) {
      updateData.isCustom = data.isCustom;
      if (data.isCustom === true) updateData.stock = 0;
    }

    if (data.isSample !== undefined) {
      updateData.isSample =
        typeof data.isSample === "string"
          ? data.isSample === "true"
          : Boolean(data.isSample);
    }

    if (data.isMadeByOrder !== undefined) {
      updateData.isMadeByOrder = data.isMadeByOrder;
    }

    if (data.isActive !== undefined) {
      updateData.isActive =
        typeof data.isActive === "string"
          ? data.isActive === "true"
          : Boolean(data.isActive);
    }

    if (data.stock !== undefined) {
      const isCustomStatus = data.isCustom ?? existing.isCustom;
      updateData.stock = isCustomStatus ? 0 : data.stock;
    }

    if (data.categoryId !== undefined) updateData.categoryId = data.categoryId;

    if (data.itemCategoryId !== undefined)
      updateData.itemCategoryId = data.itemCategoryId;
    if (data.itemNameId !== undefined) updateData.itemNameId = data.itemNameId;

    if (data.weight !== undefined) updateData.weight = data.weight;
    if (data.width !== undefined) updateData.width = data.width;
    if (data.height !== undefined) updateData.height = data.height;
    if (data.length !== undefined) updateData.length = data.length;

    if (data.mockupAreaX !== undefined)
      updateData.mockupAreaX = data.mockupAreaX;
    if (data.mockupAreaY !== undefined)
      updateData.mockupAreaY = data.mockupAreaY;
    if (data.mockupAreaWidth !== undefined)
      updateData.mockupAreaWidth = data.mockupAreaWidth;
    if (data.mockupAreaHeight !== undefined)
      updateData.mockupAreaHeight = data.mockupAreaHeight;

    if (data.isMultiFace !== undefined)
      updateData.isMultiFace = data.isMultiFace;
    if (data.mockupFrontImageId !== undefined)
      updateData.mockupFrontImageId = data.mockupFrontImageId;
    if (data.mockupBackImageId !== undefined)
      updateData.mockupBackImageId = data.mockupBackImageId;

    if (data.colorMockupTrigger !== undefined) {
      updateData.colorMockupTrigger = data.colorMockupTrigger;
    }

    // Sync Tags
    if (tagIds !== undefined) {
      updateData.tags = {
        set: tagIds.map((tagId) => ({ id: tagId })),
      };
    }

    const resultingIsActive =
      updateData.isActive !== undefined
        ? updateData.isActive
        : existing.isActive;

    if (resultingIsActive) {
      const catId = updateData.categoryId || existing.categoryId;
      if (catId) {
        const cat = await this.prisma.productCategory.findUnique({
          where: { id: catId },
          select: { isActive: true, name_id: true },
        });
        if (cat && !cat.isActive) {
          throw new ApiError(
            `Kategori "${cat.name_id}" sedang nonaktif. Tidak dapat mengaktifkan atau menetapkan produk aktif ke kategori nonaktif.`,
            400,
          );
        }
      }

      const itemCatId =
        updateData.itemCategoryId !== undefined
          ? updateData.itemCategoryId
          : existing.itemCategoryId;
      if (itemCatId) {
        const ic = await this.prisma.itemCategory.findUnique({
          where: { id: itemCatId },
          select: { isActive: true, name: true },
        });
        if (ic && !ic.isActive) {
          throw new ApiError(
            `Item category "${ic.name}" sedang nonaktif. Tidak dapat mengaktifkan atau menetapkan produk aktif ke item category nonaktif.`,
            400,
          );
        }
      }

      const inameId =
        updateData.itemNameId !== undefined
          ? updateData.itemNameId
          : existing.itemNameId;
      if (inameId) {
        const iname = await this.prisma.itemName.findUnique({
          where: { id: inameId },
          select: { isActive: true, name: true },
        });
        if (iname && !iname.isActive) {
          throw new ApiError(
            `Item name "${iname.name}" sedang nonaktif. Tidak dapat mengaktifkan atau menetapkan produk aktif ke item name nonaktif.`,
            400,
          );
        }
      }

      const matId =
        updateData.materialTypeId !== undefined
          ? updateData.materialTypeId
          : existing.materialTypeId;
      if (matId) {
        const mat = await this.prisma.materialType.findUnique({
          where: { id: matId },
          select: { isActive: true, name: true },
        });
        if (mat && !mat.isActive) {
          throw new ApiError(
            `Material "${mat.name}" sedang nonaktif. Tidak dapat mengaktifkan atau menetapkan produk aktif ke material nonaktif.`,
            400,
          );
        }
      }
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: updateData,
      include: {
        category: true,
        itemCategory: true,
        itemName: true,
        materialType: true,
        images: true,
        videos: true,
        productVariants: true,
        attributeValues: {
          include: {
            attributeValue: {
              include: { attribute: true },
            },
          },
        },
        priceTiers: true,
        tags: true,
      },
    });

    return updated;
  }

  async updatePriceTiers(
    id: string,
    data: {
      minQuantity: number;
      maxQuantity?: number;
      price: number | string;
    }[],
  ) {
    if (
      await this.prisma.product.count({
        where: { id, potentialKey: { not: null } },
      })
    )
      throw new ApiError(
        "Potential Product tidak memiliki harga katalog.",
        400,
      );
    // 1. VALIDASI DATA (Sama seperti di createProduct)
    if (data.length > 0) {
      // Urutkan berdasarkan minQuantity
      const sortedTiers = data.sort((a, b) => a.minQuantity - b.minQuantity);

      for (let i = 0; i < sortedTiers.length; i++) {
        const current = sortedTiers[i];
        const next = sortedTiers[i + 1];

        // Cek Min > Max
        if (current.maxQuantity && current.minQuantity > current.maxQuantity) {
          throw new ApiError(
            `Invalid tier range: ${current.minQuantity} - ${current.maxQuantity}`,
            400,
          );
        }

        // Cek Overlap
        if (
          next &&
          current.maxQuantity &&
          next.minQuantity <= current.maxQuantity
        ) {
          throw new ApiError(
            `Price tiers overlap between range ending at ${current.maxQuantity} and starting at ${next.minQuantity}`,
            400,
          );
        }
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.priceTier.deleteMany({ where: { productId: id } });

      // B. Buat Tier Baru (Jika ada data)
      if (data.length > 0) {
        await tx.priceTier.createMany({
          data: data.map((t) => ({
            productId: id,
            minQuantity: t.minQuantity,
            maxQuantity: t.maxQuantity ?? null,
            price: t.price.toString(),
          })),
        });
      }
    });

    return this.getProductById(id);
  }

  async updateMasterPrice(
    id: string,
    payload: {
      basePrice: number | string;
      basePriceAir?: number | string | null;
      availableFreightModes?: string | null;
      showFreightSelector?: boolean | null;
      activeVendorPriceRecordId?: string | null;
      activePriceFreightMode?: string | null;
      foreignPrice?: number | string | null;
      currencyCode?: string | null;
      exchangeRate?: number | string | null;
      additionalFee?: number | string | null;
      foreignPriceAdjuster?: number | null;
      priceTiers: {
        minQuantity: number;
        maxQuantity?: number | null;
        price: number | string;
        freightMode?: string | null;
      }[];
    },
  ) {
    const {
      basePrice,
      basePriceAir,
      availableFreightModes,
      showFreightSelector,
      activeVendorPriceRecordId,
      activePriceFreightMode,
      priceTiers,
      foreignPrice,
      currencyCode,
      exchangeRate,
      additionalFee,
      foreignPriceAdjuster,
    } = payload;

    // Validate tier ranges separately per freightMode (SEA vs AIR)
    if (priceTiers.length > 0) {
      const seaTiers = priceTiers
        .filter((t) => !t.freightMode || t.freightMode === "SEA")
        .sort((a, b) => a.minQuantity - b.minQuantity);
      const airTiers = priceTiers
        .filter((t) => t.freightMode === "AIR")
        .sort((a, b) => a.minQuantity - b.minQuantity);

      for (const group of [seaTiers, airTiers]) {
        for (let i = 0; i < group.length; i++) {
          const current = group[i];
          const next = group[i + 1];
          if (
            current.maxQuantity &&
            current.minQuantity > current.maxQuantity
          ) {
            throw new ApiError(
              `Invalid tier range: ${current.minQuantity} - ${current.maxQuantity}`,
              400,
            );
          }
          if (
            next &&
            current.maxQuantity &&
            next.minQuantity <= current.maxQuantity
          ) {
            throw new ApiError(
              `Price tiers overlap between range ending at ${current.maxQuantity} and starting at ${next.minQuantity}`,
              400,
            );
          }
        }
      }
    }

    return await this.prisma.$transaction(
      async (tx) => {
        // 1. Get the current product details before update to compare basePrice and tiers
        const oldProduct = await tx.product.findUnique({
          where: { id },
          include: {
            priceTiers: true,
            productVariants: {
              include: {
                priceTiers: true,
                attributeValues: true,
              },
            },
            attributeValues: true,
          },
        });

        if (oldProduct?.potentialKey)
          throw new ApiError(
            "Potential Product tidak memiliki harga katalog.",
            400,
          );
        const oldBasePrice = oldProduct?.basePrice
          ? Number(oldProduct.basePrice)
          : 0;

        const product = await tx.product.update({
          where: { id },
          data: {
            basePrice: basePrice.toString(),
            basePriceAir:
              basePriceAir !== undefined &&
              basePriceAir !== null &&
              basePriceAir !== ""
                ? basePriceAir.toString()
                : null,
            availableFreightModes: availableFreightModes || "SEA",
            showFreightSelector:
              showFreightSelector !== undefined && showFreightSelector !== null
                ? Boolean(showFreightSelector)
                : false,
            activeVendorPriceRecordId: activeVendorPriceRecordId || null,
            activePriceFreightMode: activePriceFreightMode || null,
            foreignPrice:
              foreignPrice !== undefined && foreignPrice !== null
                ? foreignPrice.toString()
                : null,
            currencyCode: currencyCode || "IDR",
            exchangeRate:
              exchangeRate !== undefined && exchangeRate !== null
                ? exchangeRate.toString()
                : null,
            additionalFee:
              additionalFee !== undefined && additionalFee !== null
                ? additionalFee.toString()
                : null,
            foreignPriceAdjuster:
              foreignPriceAdjuster !== undefined &&
              foreignPriceAdjuster !== null
                ? Number(foreignPriceAdjuster)
                : 0,
          },
        });

        // 2. Clear existing product tiers
        await tx.priceTier.deleteMany({ where: { productId: id } });

        // 3. Insert new product tiers
        if (priceTiers.length > 0) {
          await tx.priceTier.createMany({
            data: priceTiers.map((t) => ({
              productId: id,
              minQuantity: t.minQuantity,
              maxQuantity: t.maxQuantity ?? null,
              price: t.price.toString(),
              freightMode: t.freightMode === "AIR" ? "AIR" : "SEA",
            })),
          });
        }

        // 4. Synchronize product variants (batched for performance)
        if (oldProduct && oldProduct.productVariants.length > 0) {
          const variantIds = oldProduct.productVariants.map((v) => v.id);

          // Bulk delete existing variant tiers in one query
          await tx.priceTier.deleteMany({
            where: { variantId: { in: variantIds } },
          });

          const allVariantTiersToCreate: any[] = [];

          for (const variant of oldProduct.productVariants) {
            const vPrice = variant.price ? Number(variant.price) : 0;

            // Calculate price modifier for this variant:
            let modifier = 0;
            let hasAttrModifier = false;
            if (variant.attributeValues && oldProduct.attributeValues) {
              const variantAttrValIds = new Set(
                variant.attributeValues.map((av: any) => av.attributeValueId),
              );
              for (const pav of oldProduct.attributeValues) {
                if (
                  variantAttrValIds.has(pav.attributeValueId) &&
                  pav.priceModifier !== null &&
                  pav.priceModifier !== undefined
                ) {
                  modifier += Number(pav.priceModifier) || 0;
                  hasAttrModifier = true;
                }
              }
            }

            if (!hasAttrModifier && oldBasePrice > 0 && vPrice > 0) {
              modifier = vPrice - oldBasePrice;
            }

            const newVariantPrice = Math.max(0, Number(basePrice) + modifier);
            const newVariantPriceAir =
              basePriceAir !== undefined &&
              basePriceAir !== null &&
              basePriceAir !== ""
                ? Math.max(0, Number(basePriceAir) + modifier)
                : null;

            // Apply variant price update
            await tx.productVariant.update({
              where: { id: variant.id },
              data: {
                price: newVariantPrice,
                priceAir: newVariantPriceAir
                  ? newVariantPriceAir.toString()
                  : null,
              },
            });

            if (priceTiers.length > 0) {
              for (const t of priceTiers) {
                allVariantTiersToCreate.push({
                  variantId: variant.id,
                  minQuantity: t.minQuantity,
                  maxQuantity: t.maxQuantity ?? null,
                  price: Math.max(0, Number(t.price) + modifier).toString(),
                  freightMode: t.freightMode === "AIR" ? "AIR" : "SEA",
                  productId: null,
                });
              }
            }
          }

          // Bulk insert all variant tiers in one query
          if (allVariantTiersToCreate.length > 0) {
            await tx.priceTier.createMany({
              data: allVariantTiersToCreate,
            });
          }
        }

        return product;
      },
      {
        maxWait: 15000,
        timeout: 45000,
      },
    );
  }

  // === PRIVATE MATHEMATICAL COGS FORMULA ===
  private calculateCogsAndSellingPrice(params: {
    importType: "BORONGAN" | "RESMI";
    beaMasukPercent?: number;
    ppnPercent?: number;
    pphPercent?: number;
    formECost?: number;
    insurancePercent?: number;
    handlingCost?: number;
    otherCost?: number;
    foreignPrice: number;
    gzDeliveryCost: number;
    exchangeRate: number;
    qtyPcs: number;
    qtyPerCtn: number;
    length: number;
    width: number;
    height: number;
    weight: number;
    seaFreightRate: number;
    airFreightRate: number;
    localFreight: number;
    margin: number;
    sponsorPercent: number;
    roundUpTo?: number;
  }) {
    const {
      importType,
      beaMasukPercent = 0,
      ppnPercent = 11,
      pphPercent = 2.5,
      formECost = 0,
      insurancePercent = 0,
      handlingCost = 0,
      otherCost = 0,
      foreignPrice,
      gzDeliveryCost,
      exchangeRate,
      qtyPcs,
      qtyPerCtn,
      length,
      width,
      height,
      weight,
      seaFreightRate,
      airFreightRate,
      localFreight,
      margin,
      sponsorPercent,
      roundUpTo = 1000,
    } = params;

    const safeQtyPerCtn = Math.max(1, qtyPerCtn || 1);
    const safeQtyPcs = Math.max(1, qtyPcs || safeQtyPerCtn);
    const totalCtn = Math.max(1, Math.ceil(safeQtyPcs / safeQtyPerCtn));

    const cbmPerCtn = (length * width * height) / 1000000;
    const totalCbm = cbmPerCtn * totalCtn;
    const totalSeaCbmAlloc = Math.max(0.1, totalCbm);

    const totalAirWeightAlloc = Math.max(
      totalSeaCbmAlloc,
      (weight + 2) * totalCtn,
    );

    const seaFreightCostPcs =
      importType === "RESMI"
        ? seaFreightRate / safeQtyPcs
        : (totalSeaCbmAlloc * seaFreightRate) / safeQtyPcs;
    const airFreightCostPcs =
      (totalAirWeightAlloc * airFreightRate) / safeQtyPcs;

    const gzDeliveryCostPcs = gzDeliveryCost * exchangeRate;
    const baseCostPcs = foreignPrice * exchangeRate;

    let cogsSea = 0;
    let cogsAir = 0;

    if (importType === "RESMI") {
      const formECostPcs = (formECost * exchangeRate) / safeQtyPcs;
      const insuranceCostPcs = (insurancePercent / 100) * baseCostPcs;

      const cifSeaPcs =
        baseCostPcs +
        gzDeliveryCostPcs +
        formECostPcs +
        seaFreightCostPcs +
        insuranceCostPcs;
      const cifAirPcs =
        baseCostPcs +
        gzDeliveryCostPcs +
        formECostPcs +
        airFreightCostPcs +
        insuranceCostPcs;

      const bmSeaPcs = (beaMasukPercent / 100) * cifSeaPcs;
      const bmAirPcs = (beaMasukPercent / 100) * cifAirPcs;

      const ppnSeaPcs = (ppnPercent / 100) * (cifSeaPcs + bmSeaPcs);
      const ppnAirPcs = (ppnPercent / 100) * (cifAirPcs + bmAirPcs);

      const pphSeaPcs = (pphPercent / 100) * (cifSeaPcs + bmSeaPcs);
      const pphAirPcs = (pphPercent / 100) * (cifAirPcs + bmAirPcs);

      const taxSeaPcs = bmSeaPcs + ppnSeaPcs + pphSeaPcs;
      const taxAirPcs = bmAirPcs + ppnAirPcs + pphAirPcs;

      const handlingCostPcs = handlingCost / safeQtyPcs;
      const otherCostPcs = otherCost / safeQtyPcs;

      cogsSea =
        cifSeaPcs + taxSeaPcs + handlingCostPcs + otherCostPcs + localFreight;
      cogsAir =
        cifAirPcs + taxAirPcs + handlingCostPcs + otherCostPcs + localFreight;
    } else {
      cogsSea =
        baseCostPcs + gzDeliveryCostPcs + seaFreightCostPcs + localFreight;
      cogsAir =
        baseCostPcs + gzDeliveryCostPcs + airFreightCostPcs + localFreight;
    }

    const sponsorMultiplier = 1 + sponsorPercent / 100;
    const rawSellSea = cogsSea * sponsorMultiplier + margin;
    const rawSellAir = cogsAir * sponsorMultiplier + margin;

    const sellPriceSea =
      roundUpTo > 1
        ? Math.ceil(rawSellSea / roundUpTo) * roundUpTo
        : Math.round(rawSellSea);
    const sellPriceAir =
      roundUpTo > 1
        ? Math.ceil(rawSellAir / roundUpTo) * roundUpTo
        : Math.round(rawSellAir);

    return { sellPriceSea, sellPriceAir };
  }

  // === BATCH PREVIEW MASTER PRICE ===
  async previewBatchPrices(data: BatchPriceModifierDTO) {
    const products = await this.prisma.product.findMany({
      where: {
        potentialKey: null,
        currencyCode: data.targetCurrency,
        ...(data.productIds &&
          data.productIds.length > 0 && {
            id: { in: data.productIds },
          }),
      },
      include: {
        category: true,
        priceTiers: true,
        activeVendorPriceRecord: {
          include: {
            vendor: true,
          },
        },
      },
    });

    const offsetVal = data.offsetValue || 0;
    const offsetCurr = data.offsetCurrency || "IDR";
    let offsetRate = 1;
    if (offsetCurr !== "IDR") {
      if (offsetCurr === data.targetCurrency) {
        offsetRate = data.newExchangeRate;
      } else {
        try {
          const res = await this.currencyConversion.convertCurrency({
            fromCurrency: offsetCurr,
            toCurrency: "IDR",
            amount: 1,
          });
          offsetRate = res.rate;
        } catch (error) {
          console.error(
            "[BatchPrice] Failed to convert offset currency:",
            error,
          );

          throw new ApiError(
            `Gagal mengambil kurs ${offsetCurr}/IDR. ` +
              "Preview harga dibatalkan agar tidak menghasilkan harga yang salah.",
            503,
          );
        }
      }
    }
    const idrOffset = offsetVal * offsetRate;

    const previewItems = products.map((p) => {
      const activeQuote = p.activeVendorPriceRecord;
      const rate =
        p.currencyCode === data.targetCurrency
          ? data.newExchangeRate
          : Number(p.exchangeRate) || 1;
      let basePriceCalculated = Number(p.basePrice) || 0;
      let calculatedTiers: {
        minQuantity: number;
        maxQuantity: number | null;
        price: number;
      }[] = [];

      if (activeQuote) {
        const qtyPerCtn = activeQuote.qtyPerCtn || 1;
        const moqCtn = activeQuote.moqCtn || 1;
        const roundUpToVal = Number((activeQuote as any).roundUpTo) || 1000;

        if (activeQuote.calculationMode === "FIXED") {
          if (p.priceTiers && p.priceTiers.length > 0) {
            // Recalculate using existing saved tiers
            calculatedTiers = p.priceTiers.map((t) => {
              const calc = this.calculateCogsAndSellingPrice({
                importType: activeQuote.importType as "BORONGAN" | "RESMI",
                beaMasukPercent: Number(activeQuote.beaMasukPercent) || 0,
                ppnPercent: Number(activeQuote.ppnPercent) || 0,
                pphPercent: Number(activeQuote.pphPercent) || 0,
                formECost: Number(activeQuote.formECost) || 0,
                insurancePercent: Number(activeQuote.insurancePercent) || 0,
                handlingCost: Number(activeQuote.handlingCost) || 0,
                otherCost: Number(activeQuote.otherCost) || 0,
                foreignPrice: Number(activeQuote.foreignPrice) || 0,
                gzDeliveryCost: Number(activeQuote.gzDeliveryCost) || 0,
                exchangeRate: rate,
                qtyPcs: t.minQuantity,
                qtyPerCtn,
                length: Number(activeQuote.length) || 0,
                width: Number(activeQuote.width) || 0,
                height: Number(activeQuote.height) || 0,
                weight: Number(activeQuote.weight) || 0,
                seaFreightRate: Number(activeQuote.seaFreightRate) || 0,
                airFreightRate: Number(activeQuote.airFreightRate) || 0,
                localFreight: Number(activeQuote.localFreight) || 0,
                margin: Number(activeQuote.margin) || 0,
                sponsorPercent: Number(activeQuote.sponsorPercent) * 100 || 0,
                roundUpTo: roundUpToVal,
              });

              const finalPrice =
                p.activePriceFreightMode === "SEA"
                  ? calc.sellPriceSea
                  : calc.sellPriceAir;
              return {
                minQuantity: t.minQuantity,
                maxQuantity: t.maxQuantity,
                price: finalPrice + idrOffset,
              };
            });
          } else {
            // Generate 5 MOQ steps as tiers (Fallback)
            const baseMoqCtn = Math.max(1, moqCtn || 1);
            calculatedTiers = [0, 1, 2, 3, 4].map((step) => {
              const stepCtn = baseMoqCtn + step;
              const stepPcs = stepCtn * qtyPerCtn;
              const nextStepPcs = (baseMoqCtn + step + 1) * qtyPerCtn;
              const minQuantity = stepPcs;
              const maxQuantity = step < 4 ? nextStepPcs - 1 : null;

              const calc = this.calculateCogsAndSellingPrice({
                importType: activeQuote.importType as "BORONGAN" | "RESMI",
                beaMasukPercent: Number(activeQuote.beaMasukPercent) || 0,
                ppnPercent: Number(activeQuote.ppnPercent) || 0,
                pphPercent: Number(activeQuote.pphPercent) || 0,
                formECost: Number(activeQuote.formECost) || 0,
                insurancePercent: Number(activeQuote.insurancePercent) || 0,
                handlingCost: Number(activeQuote.handlingCost) || 0,
                otherCost: Number(activeQuote.otherCost) || 0,
                foreignPrice: Number(activeQuote.foreignPrice) || 0,
                gzDeliveryCost: Number(activeQuote.gzDeliveryCost) || 0,
                exchangeRate: rate,
                qtyPcs: stepPcs,
                qtyPerCtn,
                length: Number(activeQuote.length) || 0,
                width: Number(activeQuote.width) || 0,
                height: Number(activeQuote.height) || 0,
                weight: Number(activeQuote.weight) || 0,
                seaFreightRate: Number(activeQuote.seaFreightRate) || 0,
                airFreightRate: Number(activeQuote.airFreightRate) || 0,
                localFreight: Number(activeQuote.localFreight) || 0,
                margin: Number(activeQuote.margin) || 0,
                sponsorPercent: Number(activeQuote.sponsorPercent) * 100 || 0,
                roundUpTo: roundUpToVal,
              });

              const finalPrice =
                p.activePriceFreightMode === "SEA"
                  ? calc.sellPriceSea
                  : calc.sellPriceAir;
              return {
                minQuantity,
                maxQuantity,
                price: finalPrice + idrOffset,
              };
            });
          }

          if (calculatedTiers.length > 0) {
            basePriceCalculated = calculatedTiers[0].price;
          }
        } else {
          // Handle VARIABLE mode tiers from activeQuote.tiers
          const quoteTiers = activeQuote.tiers;
          if (
            quoteTiers &&
            Array.isArray(quoteTiers) &&
            quoteTiers.length > 0
          ) {
            const sorted = [...quoteTiers].sort(
              (a: any, b: any) =>
                (Number(a.totalPcs) || 0) - (Number(b.totalPcs) || 0),
            );

            calculatedTiers = sorted.map((item: any, idx: number) => {
              const minQuantity = Number(item.totalPcs) || 1;
              const nextItem = sorted[idx + 1] as any;
              const maxQuantity = nextItem
                ? (Number(nextItem.totalPcs) || 0) - 1
                : null;

              const calc = this.calculateCogsAndSellingPrice({
                importType: activeQuote.importType as "BORONGAN" | "RESMI",
                beaMasukPercent: Number(activeQuote.beaMasukPercent) || 0,
                ppnPercent: Number(activeQuote.ppnPercent) || 0,
                pphPercent: Number(activeQuote.pphPercent) || 0,
                formECost: Number(activeQuote.formECost) || 0,
                insurancePercent: Number(activeQuote.insurancePercent) || 0,
                handlingCost: Number(activeQuote.handlingCost) || 0,
                otherCost: Number(activeQuote.otherCost) || 0,
                foreignPrice: Number(item.pricePcs) || 0,
                gzDeliveryCost:
                  Number(item.gzCost) ||
                  Number(activeQuote.gzDeliveryCost) ||
                  0,
                exchangeRate: rate,
                qtyPcs: minQuantity,
                qtyPerCtn,
                length: Number(activeQuote.length) || 0,
                width: Number(activeQuote.width) || 0,
                height: Number(activeQuote.height) || 0,
                weight: Number(activeQuote.weight) || 0,
                seaFreightRate: Number(activeQuote.seaFreightRate) || 0,
                airFreightRate: Number(activeQuote.airFreightRate) || 0,
                localFreight: Number(activeQuote.localFreight) || 0,
                margin: Number(activeQuote.margin) || 0,
                sponsorPercent: Number(activeQuote.sponsorPercent) * 100 || 0,
                roundUpTo: roundUpToVal,
              });

              const finalPrice =
                p.activePriceFreightMode === "SEA"
                  ? calc.sellPriceSea
                  : calc.sellPriceAir;
              return {
                minQuantity,
                maxQuantity,
                price: finalPrice + idrOffset,
              };
            });

            if (calculatedTiers.length > 0) {
              basePriceCalculated = calculatedTiers[0].price;
            }
          }
        }
      } else {
        // CUSTOM Mode or Local Product
        if (p.currencyCode && p.currencyCode !== "IDR") {
          basePriceCalculated =
            Number(p.foreignPrice) * rate +
            (Number(p.additionalFee) || 0) +
            idrOffset;
        } else {
          basePriceCalculated = (Number(p.basePrice) || 0) + idrOffset;
        }
      }

      const roundUp = p.activeVendorPriceRecord
        ? Number((p.activeVendorPriceRecord as any).roundUpTo) || 1000
        : 1000;
      const finalPriceRounded =
        roundUp > 1
          ? Math.ceil(basePriceCalculated / roundUp) * roundUp
          : Math.round(basePriceCalculated);

      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        categoryName: p.category?.name_id || p.category?.name_en || "-",
        currentPrice: Number(p.basePrice) || 0,
        newPrice: finalPriceRounded,
        difference: finalPriceRounded - (Number(p.basePrice) || 0),
        priceTiers: calculatedTiers.map((t) => {
          const originalTier = p.priceTiers?.find(
            (pt) => pt.minQuantity === t.minQuantity,
          );
          if (originalTier) {
            const oldBase = Number(p.basePrice) || 0;
            const oldTierPrice = Number(originalTier.price) || 0;
            const existingDiscount = Math.max(0, oldBase - oldTierPrice);
            const newTierPrice = Math.max(
              0,
              finalPriceRounded - existingDiscount,
            );
            return {
              minQuantity: t.minQuantity,
              maxQuantity: t.maxQuantity,
              price: newTierPrice,
            };
          }
          return {
            minQuantity: t.minQuantity,
            maxQuantity: t.maxQuantity,
            price:
              roundUp > 1
                ? Math.ceil(t.price / roundUp) * roundUp
                : Math.round(t.price),
          };
        }),
      };
    });

    return {
      summary: {
        totalProducts: products.length,
        targetCurrency: data.targetCurrency,
        newExchangeRate: data.newExchangeRate,
        rupiahOffset: idrOffset,
      },
      previewItems,
    };
  }

  // === BATCH UPDATE MASTER PRICE ===
  async updateBatchPrices(data: BatchPriceModifierDTO) {
    const preview = await this.previewBatchPrices(data);

    await this.prisma.$transaction(async (tx) => {
      for (const item of preview.previewItems) {
        await tx.product.update({
          where: { id: item.productId },
          data: {
            basePrice: item.newPrice.toString(),
            exchangeRate:
              (await tx.product.findUnique({ where: { id: item.productId } }))
                ?.currencyCode === data.targetCurrency
                ? data.newExchangeRate.toString()
                : undefined,
          },
        });

        // Update price tiers if generated/recalculated
        if (item.priceTiers && item.priceTiers.length > 0) {
          await tx.priceTier.deleteMany({
            where: { productId: item.productId },
          });
          await tx.priceTier.createMany({
            data: item.priceTiers.map((t) => ({
              productId: item.productId,
              minQuantity: t.minQuantity,
              maxQuantity: t.maxQuantity,
              price: t.price.toString(),
            })),
          });
        }

        // Synchronize product variants
        const prod = await tx.product.findUnique({
          where: { id: item.productId },
          include: {
            productVariants: {
              include: { attributeValues: true },
            },
            attributeValues: true,
          },
        });

        if (prod && prod.productVariants.length > 0) {
          for (const variant of prod.productVariants) {
            let modifier = 0;
            if (variant.attributeValues && prod.attributeValues) {
              const variantAttrValIds = new Set(
                variant.attributeValues.map((av: any) => av.attributeValueId),
              );
              for (const pav of prod.attributeValues) {
                if (
                  variantAttrValIds.has(pav.attributeValueId) &&
                  pav.priceModifier !== null &&
                  pav.priceModifier !== undefined
                ) {
                  modifier += Number(pav.priceModifier) || 0;
                }
              }
            }

            const newVariantPrice = Math.max(0, item.newPrice + modifier);
            await tx.productVariant.update({
              where: { id: variant.id },
              data: { price: newVariantPrice },
            });

            if (item.priceTiers && item.priceTiers.length > 0) {
              await tx.priceTier.deleteMany({
                where: { variantId: variant.id },
              });
              await tx.priceTier.createMany({
                data: item.priceTiers.map((t) => ({
                  variantId: variant.id,
                  minQuantity: t.minQuantity,
                  maxQuantity: t.maxQuantity,
                  price: Math.max(0, Number(t.price) + modifier).toString(),
                  productId: null,
                })),
              });
            }
          }
        }
      }
    });

    return {
      success: true,
      message: `Successfully updated ${preview.previewItems.length} product prices.`,
    };
  }

  // === ADD IMAGE ===
  async addImage(
    id: string,
    file?: Express.Multer.File,
    metadata?: {
      isFeatured?: boolean | string;
      altText?: string;
      url?: string;
      imageMediaAssetId?: string;
      mockupSideName?: string | null;
      attributeValueId?: string | null;
      printPositionValueId?: string | null;
      printSideValueId?: string | null;
    },
  ) {
    const selectedMedia = await resolveMediaSelection(
      this.prisma,
      metadata?.imageMediaAssetId,
      file,
      "product gallery image",
    );
    if (selectedMedia && metadata?.url !== undefined) {
      throw new ApiError(
        "Choose either URL or Media Library for product image",
        400,
      );
    }
    if (selectedMedia) {
      const product = await this.prisma.product.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!product) throw new ApiError("Product not found", 404);
      if (
        metadata?.mockupSideName ||
        metadata?.attributeValueId ||
        metadata?.printPositionValueId ||
        metadata?.printSideValueId
      ) {
        throw new ApiError(
          "Configure attributes and mockups after adding the library image",
          400,
        );
      }
      // Keep the shared Cloudinary asset ID; never substitute an artificial ID.
      // Each gallery row owns its own metadata and mockup/attribute configuration.
      const isFeatured =
        metadata?.isFeatured === true || metadata?.isFeatured === "true";
      await this.prisma.$transaction(async (tx) => {
        const lastImage = await tx.productImage.findFirst({
          where: { productId: id },
          orderBy: { sortOrder: "desc" },
          select: { sortOrder: true },
        });
        if (isFeatured) {
          await tx.productImage.updateMany({
            where: { productId: id },
            data: { isFeatured: false },
          });
        }
        await tx.productImage.create({
          data: {
            productId: id,
            url: selectedMedia.url,
            publicId: selectedMedia.publicId,
            isFeatured,
            altText: metadata?.altText || "Product Image",
            sortOrder: (lastImage?.sortOrder ?? -1) + 1,
          },
        });
      });
      return this.getProductById(id);
    }

    let secureUrl = "";
    let publicId = "";

    if (file) {
      const upload = await this.cloudinary.upload(file, {
        folder: "products",
        resource_type: "image",
      });
      secureUrl = upload.secure_url;
      publicId = upload.public_id;
    } else if (metadata?.url) {
      secureUrl = metadata.url;
      publicId = `fe_link_${Date.now()}_${Math.random()}`;
    } else {
      throw new ApiError("No image file or URL provided", 400);
    }

    const lastImage = await this.prisma.productImage.findFirst({
      where: { productId: id },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    const nextOrder = (lastImage?.sortOrder ?? -1) + 1;

    await this.prisma.productImage.create({
      data: {
        productId: id,
        url: secureUrl,
        publicId: publicId,
        isFeatured:
          metadata?.isFeatured === true || metadata?.isFeatured === "true",
        altText: metadata?.altText || "Product Image",
        mockupSideName: metadata?.mockupSideName || null,
        attributeValueId: metadata?.attributeValueId || null,
        printPositionValueId: metadata?.printPositionValueId || null,
        printSideValueId: metadata?.printSideValueId || null,
        sortOrder: nextOrder,
      },
    });

    return this.getProductById(id);
  }

  // === ADD MULTIPLE IMAGES ===
  async addMultipleImages(
    id: string,
    files: Express.Multer.File[],
    metadataList?: { isFeatured?: boolean; altText?: string }[],
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });
    if (!product) throw new ApiError("Product not found", 404);

    if (!files || files.length === 0) {
      throw new ApiError("No image files provided", 400);
    }

    const lastImage = await this.prisma.productImage.findFirst({
      where: { productId: id },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    let currentOrder = (lastImage?.sortOrder ?? -1) + 1;

    const uploadedData: {
      productId: string;
      url: string;
      publicId: string;
      isFeatured: boolean;
      altText: string;
      sortOrder: number;
    }[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const meta = metadataList?.[i];

      const upload = await this.cloudinary.upload(file, {
        folder: "products",
        resource_type: "image",
      });

      uploadedData.push({
        productId: id,
        url: upload.secure_url,
        publicId: upload.public_id,
        isFeatured: meta?.isFeatured || false,
        altText: meta?.altText || product.name || "Product Image",
        sortOrder: currentOrder++,
      });
    }

    await this.prisma.productImage.createMany({
      data: uploadedData,
    });

    return this.getProductById(id);
  }

  // === DELETE IMAGE ===
  async deleteImage(imageId: string) {
    const img = await this.prisma.productImage.findUnique({
      where: { id: imageId },
      include: { product: true },
    });
    if (!img) throw new ApiError("Image not found", 404);
    const productId = img.productId;
    await this.cloudinary.remove(img.url);
    if (img.colorMaskUrl) {
      try {
        await this.cloudinary.remove(img.colorMaskUrl);
      } catch (err) {
        console.warn(
          "⚠️ Failed to delete color mask from Cloudinary on deleteImage:",
          err,
        );
      }
    }

    if (img.product) {
      const updateData: any = {};
      if (img.product.mockupFrontImageId === imageId) {
        updateData.mockupFrontImageId = null;
      }
      if (img.product.mockupBackImageId === imageId) {
        updateData.mockupBackImageId = null;
      }
      if (Object.keys(updateData).length > 0) {
        await this.prisma.product.update({
          where: { id: productId },
          data: updateData,
        });
      }
    }

    await this.prisma.productImage.delete({ where: { id: imageId } });

    const updatedProduct = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: true,
        videos: true,
      },
    });

    if (!updatedProduct)
      throw new ApiError("Product not found after update", 404);

    return updatedProduct;
  }

  // === UPLOAD COLOR MASK ===
  async uploadColorMask(imageId: string, file?: Express.Multer.File) {
    if (!file) {
      throw new ApiError("No color mask file provided", 400);
    }

    // 1. Get the existing product image
    const existingImage = await this.prisma.productImage.findUnique({
      where: { id: imageId },
    });
    if (!existingImage) {
      throw new ApiError("Product image not found", 404);
    }

    // 2. If it already has an existing color mask in Cloudinary, delete it first
    if (existingImage.colorMaskUrl) {
      try {
        await this.cloudinary.remove(existingImage.colorMaskUrl);
      } catch (err) {
        console.warn(
          "⚠️ Failed to delete old color mask from Cloudinary:",
          err,
        );
      }
    }

    // 3. Upload new color mask to Cloudinary
    const uploadResult = await this.cloudinary.upload(file, {
      folder: "products/color-masks",
      resource_type: "image",
    });

    // 4. Update the ProductImage record
    const updatedImage = await this.prisma.productImage.update({
      where: { id: imageId },
      data: {
        colorMaskUrl: uploadResult.secure_url,
        colorMaskPublicId: uploadResult.public_id,
      },
    });

    return updatedImage;
  }

  // === ADD VIDEO ===
  async addVideo(
    id: string,
    data: {
      url: string;
      publicId?: string;
      title?: string;
      altText?: string;
      isFeatured?: boolean;
    },
  ) {
    // 1. Cek apakah produk ada
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new ApiError("Product not found", 404);
    }

    const lastVideo = await this.prisma.productVideo.findFirst({
      where: { productId: id },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    const nextOrder = (lastVideo?.sortOrder ?? -1) + 1;

    await this.prisma.productVideo.create({
      data: {
        productId: id,
        url: data.url,
        publicId: data.publicId || `manual_${Date.now()}`,
        title: data.title || product.name,
        altText: data.altText || product.name,
        isFeatured: data.isFeatured || false,
        sortOrder: nextOrder,
      },
    });

    return this.getProductById(id);
  }

  // === REORDER MEDIA (IMAGES OR VIDEOS) ===
  async reorderMedia(
    productId: string,
    type: "image" | "video",
    orderedIds: string[],
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    if (!product) throw new ApiError("Product not found", 404);

    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw new ApiError("orderedIds must be a non-empty array of IDs", 400);
    }

    await this.prisma.$transaction(async (tx) => {
      if (type === "image") {
        for (let i = 0; i < orderedIds.length; i++) {
          await tx.productImage.update({
            where: { id: orderedIds[i], productId },
            data: { sortOrder: i },
          });
        }
      } else if (type === "video") {
        for (let i = 0; i < orderedIds.length; i++) {
          await tx.productVideo.update({
            where: { id: orderedIds[i], productId },
            data: { sortOrder: i },
          });
        }
      } else {
        throw new ApiError(
          "Invalid media type. Must be 'image' or 'video'",
          400,
        );
      }
    });

    return this.getProductById(productId);
  }

  // === DELETE VIDEO ===
  async deleteVideo(videoId: string) {
    const vid = await this.prisma.productVideo.findUnique({
      where: { id: videoId },
    });
    if (!vid) throw new ApiError("Video not found", 404);
    const productId = vid.productId;
    await this.cloudinary.remove(vid.url);
    await this.prisma.productVideo.delete({ where: { id: videoId } });

    const updatedProduct = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: true,
        videos: true,
      },
    });

    if (!updatedProduct)
      throw new ApiError("Product not found after update", 404);

    return updatedProduct;
  }

  // == DELETE PRODUCT (SMART SAFE DELETE) ===
  async deleteProduct(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: { id: true, name: true, potentialKey: true },
    });

    if (!product || product.potentialKey) {
      throw new ApiError("Produk tidak ditemukan.", 404);
    }

    // 1. Check transaction references across orders, quotations, invoices, etc.
    const [
      orderCount,
      quotationCount,
      purchaseCount,
      invoiceCount,
      replacementCount,
      webOrderCount,
      cashflowCount,
    ] = await Promise.all([
      this.prisma.orderProduct.count({ where: { productId: id } }),
      this.prisma.quotationItem.count({ where: { productId: id } }),
      this.prisma.purchaseOrderItem.count({ where: { productId: id } }),
      this.prisma.invoiceItem.count({ where: { productId: id } }),
      this.prisma.replacementOrderProduct.count({ where: { productId: id } }),
      this.prisma.webOrderItem.count({ where: { productId: id } }),
      this.prisma.cashflowRevenue.count({ where: { productId: id } }),
    ]);

    const totalTransactions =
      orderCount +
      quotationCount +
      purchaseCount +
      invoiceCount +
      replacementCount +
      webOrderCount +
      cashflowCount;

    if (totalTransactions > 0) {
      const details: string[] = [];
      if (orderCount > 0) details.push(`${orderCount} pesanan`);
      if (quotationCount > 0) details.push(`${quotationCount} quotation`);
      if (purchaseCount > 0) details.push(`${purchaseCount} purchase order`);
      if (invoiceCount > 0) details.push(`${invoiceCount} invoice`);
      if (replacementCount > 0)
        details.push(`${replacementCount} replacement order`);
      if (webOrderCount > 0) details.push(`${webOrderCount} web order`);
      if (cashflowCount > 0) details.push(`${cashflowCount} cashflow revenue`);

      throw new ApiError(
        `Produk "${product.name}" tidak dapat dihapus karena sudah memiliki riwayat transaksi (${details.join(", ")}). Silakan nonaktifkan status produk untuk menyembunyikannya dari katalog.`,
        400,
      );
    }

    // 2. Collect image/video public IDs for background Cloudinary cleanup
    const [images, videos] = await Promise.all([
      this.prisma.productImage.findMany({
        where: { productId: id },
        select: { publicId: true, colorMaskPublicId: true },
      }),
      this.prisma.productVideo.findMany({
        where: { productId: id },
        select: { publicId: true },
      }),
    ]);

    // 3. Atomic database deletion
    await this.prisma.$transaction(async (tx) => {
      // Clear active price reference and disconnect tags on product first
      await tx.product.update({
        where: { id },
        data: {
          activeVendorPriceRecordId: null,
          tags: { set: [] },
        },
      });

      // Cart items
      await tx.cartItem.deleteMany({ where: { productId: id } });

      // Product-level price tiers
      await tx.priceTier.deleteMany({ where: { productId: id } });

      // Variants & variant children
      const variants = await tx.productVariant.findMany({
        where: { productId: id },
        select: { id: true },
      });
      const variantIds = variants.map((v) => v.id);

      if (variantIds.length > 0) {
        await tx.priceTier.deleteMany({
          where: { variantId: { in: variantIds } },
        });
        await tx.productVariantAttributeValue.deleteMany({
          where: { variantId: { in: variantIds } },
        });
        await tx.productVariantImage.deleteMany({
          where: { variantId: { in: variantIds } },
        });
        await tx.productVariant.deleteMany({
          where: { id: { in: variantIds } },
        });
      }

      // Mockup areas & images
      const imgList = await tx.productImage.findMany({
        where: { productId: id },
        select: { id: true },
      });
      const imgIds = imgList.map((img) => img.id);
      if (imgIds.length > 0) {
        await tx.productImageMockupArea.deleteMany({
          where: { productImageId: { in: imgIds } },
        });
        await tx.productImage.deleteMany({ where: { id: { in: imgIds } } });
      }

      // Videos
      await tx.productVideo.deleteMany({ where: { productId: id } });

      // Attribute values link
      await tx.productAttributeValue.deleteMany({ where: { productId: id } });

      // SEO
      await tx.productSEO.deleteMany({ where: { productId: id } });

      // Articles relation
      await tx.articleProduct.deleteMany({ where: { productId: id } });

      // Vendor price records
      await tx.vendorPriceRecord.deleteMany({ where: { productId: id } });

      // Product-specific attributes if any
      const customAttributes = await tx.attribute.findMany({
        where: { productId: id },
        select: { id: true },
      });
      const customAttrIds = customAttributes.map((a) => a.id);
      if (customAttrIds.length > 0) {
        await tx.attributeValue.deleteMany({
          where: { attributeId: { in: customAttrIds } },
        });
        await tx.attribute.deleteMany({
          where: { id: { in: customAttrIds } },
        });
      }

      // Core Product
      await tx.product.delete({ where: { id } });
    });

    // 4. Background media cleanup (Fail-safe)
    (async () => {
      for (const img of images) {
        if (img.publicId) {
          try {
            await this.cloudinary.delete(img.publicId);
          } catch (err) {
            console.warn(
              `[DeleteProduct] Failed to delete image ${img.publicId}:`,
              err,
            );
          }
        }
        if (img.colorMaskPublicId) {
          try {
            await this.cloudinary.delete(img.colorMaskPublicId);
          } catch (err) {
            console.warn(
              `[DeleteProduct] Failed to delete mask ${img.colorMaskPublicId}:`,
              err,
            );
          }
        }
      }
      for (const vid of videos) {
        if (vid.publicId) {
          try {
            await this.cloudinary.delete(vid.publicId);
          } catch (err) {
            console.warn(
              `[DeleteProduct] Failed to delete video ${vid.publicId}:`,
              err,
            );
          }
        }
      }
    })().catch((err) =>
      console.error("[DeleteProduct] Background cleanup error:", err),
    );

    return {
      success: true,
      message: `Produk "${product.name}" berhasil dihapus permanen.`,
      id,
    };
  }

  // === UPDATE PRODUCT VARIANTS (CREATE/UPDATE/DELETE) ===
  async updateProductVariants(
    dto: UpdateProductVariantsDTO,
    files: UpdateProductVariantFiles,
  ) {
    const { productId, variants } = dto;
    const selectedVariantMedia = await prepareVariantUpdateMedia(
      this.prisma,
      dto,
      files,
    );

    const existingVariants = await this.prisma.productVariant.findMany({
      where: { productId },
      select: { id: true, sku: true },
    });

    const productCore = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { sku: true },
    });

    if (!productCore) {
      throw new Error("Product not found.");
    }

    const existingIds = existingVariants.map((v) => v.id);

    const incomingIds = variants
      .filter((v) => v.variantId && !v._isDeleted)
      .map((v) => v.variantId);
    // 2. DELETE VARIANTS (Kode yang Anda sediakan)

    const idsToDelete = existingIds
      .filter((id) => !incomingIds.includes(id))
      .concat(
        variants
          .filter((v) => v._isDeleted && v.variantId)
          .map((v) => v.variantId as string),
      );
    if (idsToDelete.length > 0) {
      await this.prisma.productVariantImage.deleteMany({
        where: { variantId: { in: idsToDelete } },
      });

      await this.prisma.productVariantAttributeValue.deleteMany({
        where: { variantId: { in: idsToDelete } },
      });

      await this.prisma.productVariant.deleteMany({
        where: { id: { in: idsToDelete } },
      });
    }
    // 3. GET NEXT VARIANT INDEX (Diperlukan untuk SKU baru)

    // Cari nomor urut varian tertinggi saat ini untuk produk ini
    const lastVariant = await this.prisma.productVariant.findFirst({
      where: { productId },
      orderBy: { sku: "desc" }, // Lebih baik diurutkan berdasarkan SKU untuk menemukan urutan tertinggi
      select: { sku: true },
    });
    let variantIndexCounter = 1;

    if (lastVariant && lastVariant.sku) {
      // Coba ekstrak nomor urut dari SKU (misal: 'PROD-SKU-VAR-10' -> 10)
      const match = lastVariant.sku.match(/-VAR-(\d+)$/);
      if (match) {
        variantIndexCounter = parseInt(match[1]) + 1;
      } else {
        const remainingVariants = await this.prisma.productVariant.count({
          where: { productId },
        });
      }
    } else {
      const remainingVariants = await this.prisma.productVariant.count({
        where: { productId },
      });
      variantIndexCounter = remainingVariants + 1;
    }

    // 4. PROCESS EACH VARIANT (CREATE/UPDATE)
    for (let index = 0; index < variants.length; index++) {
      const v = variants[index];

      if (v._isDeleted) continue;

      let variantId = v.variantId;
      let finalSku = v.sku;

      if (!variantId) {
        if (!v.sku || v.sku.trim() === "") {
          finalSku = `${productCore.sku}-VAR-${variantIndexCounter}`;
          variantIndexCounter++;
        }

        const created = await this.prisma.productVariant.create({
          data: {
            productId,
            sku: finalSku,
            price: v.price,
            description: v.description ?? null,
            stock: v.stock,
            variantName: v.variantName,
            weight: v.weight ?? null,
            width: v.width ?? null,
            height: v.height ?? null,
            length: v.length ?? null,
            priceTiers:
              v.priceTiers && v.priceTiers.length > 0
                ? {
                    createMany: {
                      data: v.priceTiers.map((tier) => ({
                        minQuantity: tier.minQuantity,
                        maxQuantity: tier.maxQuantity ?? null,
                        price: tier.price.toString(),
                        productId: null,
                      })),
                    },
                  }
                : undefined,
          },
        });
        variantId = created.id;
      } else {
        if (!v.sku || v.sku.trim() === "") {
          const existing = existingVariants.find((e) => e.id === variantId);
          finalSku = existing?.sku ?? "";
        }

        await this.prisma.productVariant.update({
          where: { id: variantId },
          data: {
            sku: finalSku,
            price: v.price,
            stock: v.stock,
            variantName: v.variantName,
            description: v.description ?? null,
            weight: v.weight ?? null,
            width: v.width ?? null,
            height: v.height ?? null,
            length: v.length ?? null,
          },
        });

        await this.prisma.priceTier.deleteMany({
          where: { variantId: variantId },
        });

        // 2. Buat price tier baru jika ada
        if (v.priceTiers && v.priceTiers.length > 0) {
          await this.prisma.priceTier.createMany({
            data: v.priceTiers.map((tier) => ({
              variantId: variantId,
              minQuantity: tier.minQuantity,
              maxQuantity: tier.maxQuantity ?? null,
              price: tier.price.toString(),
              productId: null,
            })),
          });
        }
      }

      await this.prisma.productVariantAttributeValue.deleteMany({
        where: { variantId },
      });

      await this.prisma.productVariantAttributeValue.createMany({
        data: v.attributeValueIds.map((avId) => ({
          variantId,
          attributeValueId: avId,
        })),
        skipDuplicates: true,
      });

      const FEImages = v.images;
      const allUploadedFiles = files.variantImages || [];
      const uploadedResults = [];

      for (let i = 0; i < FEImages.length; i++) {
        const img = FEImages[i];
        const selectedAsset = selectedVariantMedia.get(img);
        if (selectedAsset) {
          uploadedResults.push({
            tempIndex: i,
            url: selectedAsset.url,
            publicId: selectedAsset.publicId,
          });
        } else if (img.fileIndex != null) {
          const file = allUploadedFiles[img.fileIndex];
          if (!file) continue;

          const upload = await this.cloudinary.upload(file, {
            folder: "products/variants",
            resource_type: "image",
          });

          uploadedResults.push({
            tempIndex: i,
            url: upload.secure_url,
            publicId: upload.public_id,
          });
        }
      }
      // 7. DELETE REMOVED IMAGES

      const dbImages = await this.prisma.productVariantImage.findMany({
        where: { variantId },
        select: { id: true, publicId: true },
      });

      const dbIds = dbImages.map((i) => i.id);
      const incomingIdsImages = FEImages.filter(
        (i) => i.id && !i._isDeleted,
      ).map((i) => i.id);

      const toDelete = dbIds.filter((id) => !incomingIdsImages.includes(id));

      for (const id of toDelete) {
        const img = dbImages.find((x) => x.id === id);
        if (img) {
          // Keep remote files until ML7 usage-aware cleanup. Remove only this reference.
          await this.prisma.productVariantImage.delete({ where: { id } });
        }
      }

      for (let i = 0; i < FEImages.length; i++) {
        const img = FEImages[i];

        if (img._isDeleted) continue;

        if (!img.id) {
          const uploadInfo = uploadedResults.find((u) => u.tempIndex === i);
          if (!uploadInfo) continue;

          await this.prisma.productVariantImage.create({
            data: {
              variantId,
              url: uploadInfo.url,
              publicId: uploadInfo.publicId,
              isFeatured: img.isFeatured ?? false,
              altText: img.altText ?? "",
            },
          });
        } // UPDATE OLD IMAGE
        else {
          await this.prisma.productVariantImage.update({
            where: { id: img.id },
            data: {
              isFeatured: img.isFeatured,
              altText: img.altText,
            },
          });
        }
      }
    }
    // 9. RETURN UPDATED VARIANTS

    const updatedVariants = await this.prisma.productVariant.findMany({
      where: { productId },
      include: {
        images: {
          orderBy: { isFeatured: "desc" },
        },
        attributeValues: {
          include: {
            attributeValue: {
              include: {
                attribute: true,
              },
            },
          },
        },
      },
    });

    return {
      message: "Product variants updated successfully.",
      variants: updatedVariants,
    };
  }

  // ====================================================================
  // UPDATE PRODUCT ATTRIBUTES - SAFE TRANSACTION
  // ====================================================================
  async updateProductAttributes(dto: UpdateProductAttributesDTO) {
    const {
      productId,
      attributeValueIds,
      priceModifiers = {},
      weights = {},
      widths = {},
      heights = {},
      lengths = {},
      orderedAttributeIds,
      orderedAttributeValueIds,
    } = dto;

    // =====================================================
    // 1. VALIDATE INPUT
    // =====================================================

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });

    if (!product) {
      throw new ApiError("Product not found", 404);
    }

    const uniqueValueIds = [...new Set(attributeValueIds)];

    const attributeValues =
      uniqueValueIds.length > 0
        ? await this.prisma.attributeValue.findMany({
            where: {
              id: { in: uniqueValueIds },
            },
            select: {
              id: true,
              attributeId: true,
            },
          })
        : [];

    if (attributeValues.length !== uniqueValueIds.length) {
      throw new ApiError("One or more attribute values were not found", 400);
    }

    // =====================================================
    // 2. PREPARE RELATION DATA
    // =====================================================

    const insertData = attributeValues.map((av) => ({
      productId,
      attributeValueId: av.id,
      attributeId: av.attributeId,

      priceModifier:
        priceModifiers[av.id] !== undefined ? Number(priceModifiers[av.id]) : 0,

      weight: weights[av.id] != null ? Number(weights[av.id]) : null,

      width: widths[av.id] != null ? Number(widths[av.id]) : null,

      height: heights[av.id] != null ? Number(heights[av.id]) : null,

      length: lengths[av.id] != null ? Number(lengths[av.id]) : null,
    }));

    // =====================================================
    // 3. DATABASE TRANSACTION
    // =====================================================

    await this.prisma.$transaction(
      async (tx) => {
        // Delete existing relations
        await tx.productAttributeValue.deleteMany({
          where: { productId },
        });

        // Recreate relations
        if (insertData.length > 0) {
          await tx.productAttributeValue.createMany({
            data: insertData,
            skipDuplicates: true,
          });
        }

        // Update attribute positions
        if (orderedAttributeIds?.length) {
          for (let i = 0; i < orderedAttributeIds.length; i++) {
            await tx.attribute.updateMany({
              where: {
                id: orderedAttributeIds[i],
              },
              data: {
                position: i,
              },
            });
          }
        }

        // Update attribute value positions
        if (orderedAttributeValueIds?.length) {
          for (let i = 0; i < orderedAttributeValueIds.length; i++) {
            await tx.attributeValue.updateMany({
              where: {
                id: orderedAttributeValueIds[i],
              },
              data: {
                position: i,
              },
            });
          }
        }
      },
      {
        timeout: 30000,
      },
    );

    return {
      message: "Product attributes updated successfully.",
    };
  }

  // === UPDATE VARIANT IMAGES (CREATE/UPDATE/DELETE) ===
  async updateVariantImages(
    productId: string,
    variantId: string,
    metadata: {
      images: {
        id: string | null;
        altText: string | null;
        isFeatured: boolean | null;
      }[];
    },
    files: { images?: Express.Multer.File[] },
  ) {
    // === 1. VALIDATE VARIANT ===
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, productId },
    });

    if (!variant) {
      throw new ApiError("Variant tidak ditemukan pada product ini", 404);
    }

    // === 2. GET EXISTING IMAGES ===
    const existingImages = await this.prisma.productVariantImage.findMany({
      where: { variantId },
    });

    const existingMap = new Map(existingImages.map((img) => [img.id, img]));

    const incomingIds = metadata.images
      .filter((x) => x.id !== null)
      .map((x) => x.id as string);

    // === 3. DELETE IMAGES THAT ARE NOT SENT ANYMORE ===
    for (const old of existingImages) {
      if (!incomingIds.includes(old.id)) {
        // delete from Cloudinary
        try {
          await this.cloudinary.remove(old.publicId);
        } catch (e) {
          console.warn("Cloudinary delete failed", e);
        }

        await this.prisma.productVariantImage.delete({
          where: { id: old.id },
        });
      }
    }

    const resultImages = [];

    // === 4. PROCESS EACH IMAGE COMING FROM FRONTEND ===
    for (let i = 0; i < metadata.images.length; i++) {
      const meta = metadata.images[i];
      const file = files?.images?.[i] || null; // file untuk posisi ini

      // 4A. CREATE NEW IMAGE
      if (meta.id === null) {
        if (!file) {
          throw new ApiError(
            `File untuk image baru index ${i} tidak ditemukan`,
            400,
          );
        }

        const uploaded = await this.cloudinary.upload(file, {
          folder: "products/variants",
          resource_type: "image",
        });

        const created = await this.prisma.productVariantImage.create({
          data: {
            variantId,
            url: uploaded.secure_url,
            publicId: uploaded.public_id,
            altText: meta.altText || "",
            isFeatured: meta.isFeatured ?? false,
          },
        });

        resultImages.push(created);
        continue;
      }

      // 4B. UPDATE EXISTING IMAGE WITHOUT NEW FILE
      if (meta.id && !file) {
        const updated = await this.prisma.productVariantImage.update({
          where: { id: meta.id },
          data: {
            altText: meta.altText ?? undefined,
            isFeatured: meta.isFeatured ?? undefined,
          },
        });

        resultImages.push(updated);
        continue;
      }

      // 4C. UPDATE EXISTING IMAGE + REPLACE FILE
      if (meta.id && file) {
        const old = existingMap.get(meta.id);
        if (!old) continue;

        // delete old from Cloudinary
        try {
          await this.cloudinary.remove(old.publicId);
        } catch (err) {
          console.warn("Failed delete old variant image", err);
        }

        // upload new
        const uploaded = await this.cloudinary.upload(file, {
          folder: "products/variants",
          resource_type: "image",
        });

        const updated = await this.prisma.productVariantImage.update({
          where: { id: meta.id },
          data: {
            url: uploaded.secure_url,
            publicId: uploaded.public_id,
            altText: meta.altText ?? old.altText,
            isFeatured: meta.isFeatured ?? old.isFeatured,
          },
        });

        resultImages.push(updated);
      }
    }

    // === 5. RETURN ORDERED RESULT ===
    const finalImages = await this.prisma.productVariantImage.findMany({
      where: { variantId },
    });

    return {
      message: "Variant images updated successfully",
      images: finalImages,
    };
  }

  // === GET PRODUCT BY ID (INCLUDE MEDIA, VARIANTS, ATTRIBUTES, HIERARCHY) ===
  async getProductById(id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, potentialKey: null },
      include: {
        category: true,
        itemCategory: true,
        itemName: true,
        activeVendorPriceRecord: {
          include: {
            vendor: true,
          },
        },
        vendorPrices: {
          include: {
            vendor: true,
          },
        },

        // Price Tiers untuk Produk Utama
        priceTiers: {
          orderBy: { minQuantity: "asc" },
        },

        images: {
          orderBy: { sortOrder: "asc" },
          include: {
            mockupAreas: true,
          },
        },
        videos: {
          orderBy: { sortOrder: "asc" },
        },
        tags: true,
        materialType: true,

        attributeValues: {
          include: {
            attributeValue: {
              include: {
                attribute: true,
              },
            },
          },
        },

        productVariants: {
          orderBy: { createdAt: "asc" },
          include: {
            //  TAMBAHAN BARU: Mengambil Price Tiers khusus Varian
            priceTiers: {
              orderBy: { minQuantity: "asc" },
            },

            images: {
              orderBy: { isFeatured: "desc" },
            },
            attributeValues: {
              include: {
                attributeValue: {
                  include: {
                    attribute: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!product) throw new ApiError("Product not found", 404);

    // Sort product-level attributeValues in memory by attribute position and value position
    if (product.attributeValues) {
      product.attributeValues.sort((a: any, b: any) => {
        const aAttrPos = a.attributeValue?.attribute?.position ?? 0;
        const bAttrPos = b.attributeValue?.attribute?.position ?? 0;
        if (aAttrPos !== bAttrPos) return aAttrPos - bAttrPos;

        const aValPos = a.attributeValue?.position ?? 0;
        const bValPos = b.attributeValue?.position ?? 0;
        return aValPos - bValPos;
      });
    }

    // Sort variant-level attributeValues in memory by attribute position and value position
    if (product.productVariants) {
      product.productVariants.forEach((v: any) => {
        if (v.attributeValues) {
          v.attributeValues.sort((a: any, b: any) => {
            const aAttrPos = a.attributeValue?.attribute?.position ?? 0;
            const bAttrPos = b.attributeValue?.attribute?.position ?? 0;
            if (aAttrPos !== bAttrPos) return aAttrPos - bAttrPos;

            const aValPos = a.attributeValue?.position ?? 0;
            const bValPos = b.attributeValue?.position ?? 0;
            return aValPos - bValPos;
          });
        }
      });
    }

    return this.injectLegacyMockupArea(product);
  }

  // === GET ALL PRODUCTS (WITH PAGINATION, SEARCH, FILTER, & DATE RANGE) ===
  async getAllProducts(query: {
    page?: number;
    take?: number;
    search?: string;
    categoryId?: string;
    isCustom?: boolean | string;
    startDate?: string;
    endDate?: string;
  }) {
    const where: any = { potentialKey: null };

    // === Filter Pencarian ===
    if (query.search) {
      where.OR = [
        { name: { contains: query.search } },
        { sku: { contains: query.search } },
      ];
    }

    // === Filter Kategori ===
    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    // === Filter Is Custom ===
    if (query.isCustom !== undefined) {
      if (typeof query.isCustom === "string") {
        where.isCustom = query.isCustom === "true";
      } else {
        where.isCustom = query.isCustom;
      }
    }

    // === Filter Rentang Tanggal (BARU) ===
    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) {
        // gte = Greater Than or Equal (>=)
        where.createdAt.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        // lte = Less Than or Equal (<=)
        // Kita set ke akhir hari (23:59:59) agar data di tanggal tersebut tetap terbawa
        const end = new Date(query.endDate);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }

    // === Pagination & Query Data ===
    const count = await this.prisma.product.count({ where });
    const data = await this.prisma.product.findMany({
      where,
      skip: (Number(query.page || 1) - 1) * Number(query.take || 10),
      take: Number(query.take || 10),
      orderBy: { createdAt: "desc" },
      include: {
        category: true,
        priceTiers: {
          orderBy: { minQuantity: "asc" },
        },
        activeVendorPriceRecord: {
          include: {
            vendor: true,
          },
        },
        vendorPrices: {
          include: {
            vendor: true,
          },
        },
        images: {
          orderBy: { sortOrder: "asc" },
          include: {
            mockupAreas: true,
          },
        },
      },
    });

    const meta = this.pagination.generateMeta({
      count,
      page: Number(query.page || 1),
      take: Number(query.take || 10),
    });

    return { data, meta };
  }

  async getAllProductsForOrder(query?: {
    categoryId?: string;
    itemCategoryId?: string;
    isCustom?: boolean | string;
  }) {
    try {
      const where: any = { potentialKey: null };

      if (query?.categoryId) {
        where.categoryId = query.categoryId;
      }

      if (query?.itemCategoryId) {
        where.itemCategoryId = query.itemCategoryId;
      }

      if (query?.isCustom !== undefined) {
        where.isCustom =
          typeof query.isCustom === "string"
            ? query.isCustom === "true"
            : query.isCustom;
      }

      const cleanAttributeValue = (value: string | null | undefined) => {
        if (!value) return "";
        return value.split("|")[0].trim();
      };

      const products = await this.prisma.product.findMany({
        where,
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          sku: true,
          basePrice: true,
          isCustom: true,
          description: true,
          categoryId: true,
          itemCategoryId: true,
          category: {
            select: {
              id: true,
              name_id: true,
            },
          },
          itemCategory: {
            select: {
              id: true,
              name: true,
              productCategoryId: true,
            },
          },
          priceTiers: {
            select: {
              id: true,
              minQuantity: true,
              maxQuantity: true,
              price: true,
              freightMode: true,
            },
            orderBy: { minQuantity: "asc" },
          },
          attributeValues: {
            select: {
              id: true,
              priceModifier: true,
              attributeValue: {
                select: {
                  id: true,
                  value: true,
                  position: true,
                  attribute: {
                    select: {
                      id: true,
                      name: true,
                      type: true,
                      position: true,
                      attrType: {
                        select: {
                          isCustom: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          productVariants: {
            select: {
              id: true,
              variantName: true,
              price: true,
              sku: true,
              stock: true,
              priceTiers: {
                select: {
                  id: true,
                  minQuantity: true,
                  maxQuantity: true,
                  price: true,
                  freightMode: true,
                },
                orderBy: {
                  minQuantity: "asc",
                },
              },
              attributeValues: {
                select: {
                  attributeValue: {
                    select: {
                      id: true,
                      value: true,
                      position: true,
                      attribute: {
                        select: {
                          id: true,
                          name: true,
                          position: true,
                        },
                      },
                    },
                  },
                },
              },
            },
            orderBy: { variantName: "asc" },
          },
        },
      });

      return products.map((product) => {
        const groupedAttributes = new Map<
          string,
          {
            attributeId: string;
            attributeName: string;
            attributeType: string;
            isCustom: boolean;

            position: number;
            values: {
              valueId: string;
              value: string;
              position: number;
              priceModifier: number;
              productAttributeValueId: string;
            }[];
          }
        >();

        for (const pav of product.attributeValues) {
          const attributeValue = pav.attributeValue;
          const attribute = attributeValue.attribute;
          const attributeId = attribute.id;

          if (!groupedAttributes.has(attributeId)) {
            groupedAttributes.set(attributeId, {
              attributeId,
              attributeName: attribute.name,
              attributeType: attribute.type,
              isCustom: attribute.attrType?.isCustom ?? false,
              position: attribute.position,
              values: [],
            });
          }

          groupedAttributes.get(attributeId)!.values.push({
            valueId: attributeValue.id,
            value: cleanAttributeValue(attributeValue.value),
            position: attributeValue.position,
            priceModifier: Number(pav.priceModifier ?? 0),
            productAttributeValueId: pav.id,
          });
        }

        const sortedAttributes = Array.from(groupedAttributes.values()).sort(
          (a, b) => a.position - b.position,
        );

        for (const attribute of sortedAttributes) {
          attribute.values.sort((a, b) => a.position - b.position);
        }

        return {
          id: product.id,
          name: product.name,
          sku: product.sku,
          basePrice: Number(product.basePrice ?? 0),
          isCustom: product.isCustom,
          categoryId: product.categoryId,
          itemCategoryId: product.itemCategoryId,

          itemCategory: product.itemCategory
            ? {
                id: product.itemCategory.id,
                name: product.itemCategory.name,
                productCategoryId: product.itemCategory.productCategoryId,
              }
            : null,
          category: product.category
            ? {
                id: product.category.id,
                name: product.category.name_id,
              }
            : null,
          priceTiers: product.priceTiers.map((tier) => ({
            id: tier.id,
            minQuantity: tier.minQuantity,
            maxQuantity: tier.maxQuantity,
            price: Number(tier.price),
            freightMode: tier.freightMode,
          })),
          availableAttributes: sortedAttributes,
          productVariants: product.productVariants.map((variant) => ({
            id: variant.id,
            variantName: variant.variantName || "Unnamed Variant",
            sku: variant.sku,
            price: Number(variant.price ?? 0),
            stock: variant.stock,
            priceTiers: variant.priceTiers.map((tier) => ({
              id: tier.id,
              minQuantity: tier.minQuantity,
              maxQuantity: tier.maxQuantity,
              price: Number(tier.price),
              freightMode: tier.freightMode,
            })),
            combinationIds: variant.attributeValues.map(
              (item) => item.attributeValue.id,
            ),
            attributesDescription: variant.attributeValues
              .sort((a, b) => {
                const attributePosition =
                  a.attributeValue.attribute.position -
                  b.attributeValue.attribute.position;

                if (attributePosition !== 0) {
                  return attributePosition;
                }

                return a.attributeValue.position - b.attributeValue.position;
              })
              .map((item) => {
                const attributeName = item.attributeValue.attribute.name;
                const attributeValue = cleanAttributeValue(
                  item.attributeValue.value,
                );

                return `${attributeName}: ${attributeValue}`;
              })
              .join(", "),
          })),
        };
      });
    } catch (error) {
      console.error("Error in getAllProductsForOrder:", error);
      throw error;
    }
  }

  // === EXPORT PRODUCTS TO EXCEL (DENGAN FILTERING) ===
  async exportProductsToExcel(query: ProductExportQuery): Promise<Buffer> {
    const { startDate, endDate, search, categoryId, isCustom } = query;

    const where: any = { potentialKey: null };

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setDate(end.getDate() + 1);
        where.createdAt.lt = end;
      }
    }

    // Filter by Search (name or sku or slug)
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { sku: { contains: search } },
        { slug: { contains: search } },
      ];
    }

    // Filter by Category
    if (categoryId) {
      where.categoryId = categoryId;
    }

    // Filter by isCustom status
    if (isCustom && isCustom !== "ALL") {
      where.isCustom = isCustom === "true";
    }

    // 2. MENGAMBIL DATA DARI DATABASE DENGAN RELASI
    const products = await this.prisma.product.findMany({
      where,
      select: {
        id: true,
        name: true,
        sku: true,
        basePrice: true,
        isCustom: true,
        materialType: true,
        createdAt: true,

        category: {
          // 🔄 UPDATE: Ambil nama kategori dari kolom yang baru (name_id)
          select: { name_id: true },
        },

        // Ambil Attribute Values
        attributeValues: {
          select: {
            attributeValue: {
              select: { value: true },
            },
            attribute: {
              select: { name: true },
            },
          },
        },

        // Ambil Price Tiers
        priceTiers: {
          select: { minQuantity: true, price: true },
          orderBy: { minQuantity: "asc" },
        },

        // Hitung jumlah Varian (opsional, untuk ringkasan)
        _count: {
          select: { productVariants: true, images: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    // 3. MEMBUAT WORKBOOK EXCEL DENGAN EXCELJS
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Data Products");

    // Menentukan Kolom (Headers)
    worksheet.columns = [
      { header: "SKU", key: "sku", width: 20 },
      { header: "Nama Produk", key: "name", width: 45 },
      { header: "Kategori", key: "category", width: 30 },
      { header: "Harga Dasar (Rp)", key: "basePrice", width: 20 },
      { header: "Tipe Material", key: "materialType", width: 20 },
      { header: "Dapat Disesuaikan?", key: "isCustom", width: 20 },
      { header: "Attributes", key: "attributes", width: 50 },
      { header: "Price Tiers", key: "priceTiers", width: 50 },
      { header: "Jml. Varian", key: "variantCount", width: 15 },
      { header: "Jml. Gambar", key: "imageCount", width: 15 },
      { header: "Tanggal Dibuat", key: "createdAt", width: 25 },
    ];

    // Menambahkan Data Baris
    products.forEach((product) => {
      // Menggabungkan Attributes
      const attributesString = product.attributeValues
        .map(
          (pav) =>
            `${pav.attribute?.name || "N/A"}: ${pav.attributeValue.value}`,
        )
        .join("\n");

      // Menggabungkan Price Tiers
      const priceTiersString = product.priceTiers
        .map(
          (tier) => `Min. Qty ${tier.minQuantity}: Rp ${tier.price.toFixed(2)}`,
        )
        .join("\n");

      worksheet.addRow({
        sku: product.sku,
        name: product.name,
        category: product.category?.name_id || "Uncategorized",
        basePrice: product.basePrice,
        materialType: product.materialType || "N/A",
        isCustom: product.isCustom ? "Ya" : "Tidak",
        attributes: attributesString || "Tidak Ada",
        priceTiers: priceTiersString || "Harga Tunggal",
        variantCount: product._count.productVariants,
        imageCount: product._count.images,
        createdAt: product.createdAt.toLocaleString("id-ID", {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      });
    });

    // Styling Header
    const headerRow = worksheet.getRow(1);
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFF" } };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "00A86B" }, // Warna Hijau untuk Produk
      };
      cell.alignment = { vertical: "middle", horizontal: "center" };
    });

    // Styling kolom multiline (Attributes dan Price Tiers)
    worksheet
      .getColumn("attributes")
      .eachCell({ includeEmpty: false }, (cell) => {
        cell.alignment = {
          wrapText: true,
          vertical: "top",
          horizontal: "left",
        };
      });
    worksheet
      .getColumn("priceTiers")
      .eachCell({ includeEmpty: false }, (cell) => {
        cell.alignment = {
          wrapText: true,
          vertical: "top",
          horizontal: "left",
        };
      });

    // Formatting Harga Dasar
    worksheet.getColumn("basePrice").numFmt = "#,##0.00";

    // 4. MENGHASILKAN BUFFER DAN MENGEMBALIKAN
    const buffer = await workbook.xlsx.writeBuffer();
    return buffer as unknown as Buffer;
  }

  // === UPDATE PRODUCT IMAGE SEO (ALT TEXT & FEATURED) ===
  async updateProductImageSEO(imageId: string, data: UpdateProductImageDTO) {
    // 1. Cek apakah image ada
    const existingImage = await this.prisma.productImage.findUnique({
      where: { id: imageId },
    });

    if (!existingImage) {
      throw new ApiError(`Product Image with ID ${imageId} not found`, 404);
    }
    if (data.isFeatured === true) {
      await this.prisma.productImage.updateMany({
        where: {
          productId: existingImage.productId,
          id: { not: imageId },
        },
        data: { isFeatured: false },
      });
    }

    // 2. Handle color mask deletion if requested
    if (data.deleteColorMask === true && existingImage.colorMaskUrl) {
      try {
        await this.cloudinary.remove(existingImage.colorMaskUrl);
      } catch (err) {
        console.error("Failed to delete color mask from Cloudinary:", err);
      }
    }

    // 3. Update Image
    const updatedImage = await this.prisma.productImage.update({
      where: { id: imageId },
      data: {
        altText: data.altText ?? undefined,
        mockupSideName:
          data.mockupSideName !== undefined ? data.mockupSideName : undefined,
        isFeatured: data.isFeatured ?? undefined,
        attributeValueId:
          data.attributeValueId !== undefined
            ? data.attributeValueId
            : undefined,
        printPositionValueId:
          data.printPositionValueId !== undefined
            ? data.printPositionValueId
            : undefined,
        printSideValueId:
          data.printSideValueId !== undefined
            ? data.printSideValueId
            : undefined,
        ...(data.deleteColorMask === true
          ? { colorMaskUrl: null, colorMaskPublicId: null }
          : {}),
      },
    });

    return updatedImage;
  }

  // === UPDATE PRODUCT VIDEO SEO (TITLE, ALT TEXT & FEATURED) ===
  async updateProductVideoSEO(videoId: string, data: UpdateProductVideoDTO) {
    const existingVideo = await this.prisma.productVideo.findUnique({
      where: { id: videoId },
    });

    if (!existingVideo) {
      throw new ApiError(`Product Video with ID ${videoId} not found`, 404);
    }

    if (data.isFeatured === true) {
      await this.prisma.productVideo.updateMany({
        where: {
          productId: existingVideo.productId,
          id: { not: videoId },
        },
        data: { isFeatured: false },
      });
    }

    const updatedVideo = await this.prisma.productVideo.update({
      where: { id: videoId },
      data: {
        title: data.title ?? undefined,
        altText: data.altText ?? undefined,
        isFeatured: data.isFeatured ?? undefined,
        attributeValueId:
          data.attributeValueId !== undefined
            ? data.attributeValueId
            : undefined,
      },
    });

    return updatedVideo;
  }

  // ====================================================================
  // UPSERT PRODUCT SEO - SMART BILINGUAL TRANSLATION WITH DEEPL
  // ====================================================================
  async upsertProductSEO(productId: string, data: ProductSeoDTO) {
    // =====================================================
    // 1. VALIDATE PRODUCT
    // =====================================================

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });

    if (!product) {
      throw new ApiError(`Product with ID ${productId} not found`, 404);
    }

    // =====================================================
    // 2. GET EXISTING SEO
    // =====================================================

    const existingSeo = await this.prisma.productSEO.findUnique({
      where: { productId },
    });

    // =====================================================
    // 3. SMART TRANSLATION HELPER
    // =====================================================

    const getEnValue = async (
      newIdText?: string | null,
      newEnText?: string | null,
      oldIdText?: string | null,
      oldEnText?: string | null,
    ): Promise<string | null> => {
      const manualEn = newEnText?.trim();

      // Prioritaskan input Inggris manual.
      if (manualEn) {
        return manualEn;
      }

      // Jika teks Indonesia tidak dikirim, pertahankan EN lama.
      if (newIdText === undefined) {
        return oldEnText ?? null;
      }

      const currentId = newIdText?.trim() ?? "";
      const previousId = oldIdText?.trim() ?? "";

      // Jika teks Indonesia dikosongkan, jangan gunakan
      // terjemahan lama yang mungkin tidak lagi relevan.
      if (!currentId) {
        return newEnText === undefined ? (oldEnText ?? null) : null;
      }

      const sourceChanged = currentId !== previousId;

      // Auto-translate jika ID berubah, atau EN belum tersedia.
      const shouldTranslate = sourceChanged || !oldEnText?.trim();

      if (!shouldTranslate) {
        return oldEnText ?? null;
      }

      try {
        const translated = await translateWithDeepL(currentId);

        return translated.trim() || oldEnText || null;
      } catch (error) {
        console.error("❌ DeepL Product SEO translation failed:", error);

        // Tidak menyalin teks Indonesia ke field Inggris.
        // Nilai lama tetap dipertahankan.
        return oldEnText ?? null;
      }
    };

    // =====================================================
    // 4. TRANSLATE SEO FIELDS IN PARALLEL
    // =====================================================

    const [
      metaTitleEn,
      metaDescriptionEn,
      keywordsEn,
      ogTitleEn,
      ogDescriptionEn,
    ] = await Promise.all([
      getEnValue(
        data.metaTitleId,
        data.metaTitleEn,
        existingSeo?.metaTitleId,
        existingSeo?.metaTitleEn,
      ),
      getEnValue(
        data.metaDescriptionId,
        data.metaDescriptionEn,
        existingSeo?.metaDescriptionId,
        existingSeo?.metaDescriptionEn,
      ),
      getEnValue(
        data.keywordsId,
        data.keywordsEn,
        existingSeo?.keywordsId,
        existingSeo?.keywordsEn,
      ),
      getEnValue(
        data.ogTitleId,
        data.ogTitleEn,
        existingSeo?.ogTitleId,
        existingSeo?.ogTitleEn,
      ),
      getEnValue(
        data.ogDescriptionId,
        data.ogDescriptionEn,
        existingSeo?.ogDescriptionId,
        existingSeo?.ogDescriptionEn,
      ),
    ]);

    // =====================================================
    // 5. UPSERT SEO
    // =====================================================

    const seoData = await this.prisma.productSEO.upsert({
      where: { productId },

      create: {
        productId,

        // Indonesian
        metaTitleId: data.metaTitleId,
        metaDescriptionId: data.metaDescriptionId,
        keywordsId: data.keywordsId,
        canonicalUrlId: data.canonicalUrlId,
        ogTitleId: data.ogTitleId,
        ogDescriptionId: data.ogDescriptionId,
        structuredDataId: data.structuredDataId,

        // English
        metaTitleEn,
        metaDescriptionEn,
        keywordsEn,
        canonicalUrlEn: data.canonicalUrlEn,
        ogTitleEn,
        ogDescriptionEn,
        structuredDataEn: data.structuredDataEn,

        // Universal
        ogImage: data.ogImage,
      },

      update: {
        // Indonesian
        ...(data.metaTitleId !== undefined && {
          metaTitleId: data.metaTitleId,
        }),
        ...(data.metaDescriptionId !== undefined && {
          metaDescriptionId: data.metaDescriptionId,
        }),
        ...(data.keywordsId !== undefined && {
          keywordsId: data.keywordsId,
        }),
        ...(data.canonicalUrlId !== undefined && {
          canonicalUrlId: data.canonicalUrlId,
        }),
        ...(data.ogTitleId !== undefined && {
          ogTitleId: data.ogTitleId,
        }),
        ...(data.ogDescriptionId !== undefined && {
          ogDescriptionId: data.ogDescriptionId,
        }),
        ...(data.structuredDataId !== undefined && {
          structuredDataId: data.structuredDataId,
        }),

        // English
        metaTitleEn,
        metaDescriptionEn,
        keywordsEn,
        ogTitleEn,
        ogDescriptionEn,

        ...(data.canonicalUrlEn !== undefined && {
          canonicalUrlEn: data.canonicalUrlEn,
        }),
        ...(data.structuredDataEn !== undefined && {
          structuredDataEn: data.structuredDataEn,
        }),

        // Universal
        ...(data.ogImage !== undefined && {
          ogImage: data.ogImage,
        }),
      },
    });

    return seoData;
  }

  // === GET PRODUCT SEO (Optional, untuk menampilkan data di form) ===
  async getProductSEO(productId: string) {
    const seoData = await this.prisma.productSEO.findUnique({
      where: { productId },
    });

    // Return null atau object kosong jika belum ada, agar frontend tidak error
    return seoData || {};
  }

  // === GENERATE SKU OTOMATIS BERBASIS HIRARKI & MATERIAL ===
  async generateSku(params: {
    productName: string;
    categoryId: string;
    itemCategoryId: string;
    itemNameId: string;
    materialTypeId: string;
  }): Promise<string> {
    const {
      productName,
      categoryId,
      itemCategoryId,
      itemNameId,
      materialTypeId,
    } = params;

    // 1. Validasi Input
    if (
      !productName ||
      !categoryId ||
      !itemCategoryId ||
      !itemNameId ||
      !materialTypeId
    ) {
      throw new ApiError(
        "Semua pilihan kategori dan material wajib diisi untuk membuat SKU",
        400,
      );
    }

    // 2. Ambil semua kode hirarki secara bersamaan (Parallel Fetch)
    const [cat, itemCat, itemName, mat] = await Promise.all([
      this.prisma.productCategory.findUnique({
        where: { id: categoryId },
        select: { code: true },
      }),
      this.prisma.itemCategory.findUnique({
        where: { id: itemCategoryId },
        select: { code: true },
      }),
      this.prisma.itemName.findUnique({
        where: { id: itemNameId },
        select: { code: true },
      }),
      this.prisma.materialType.findUnique({
        where: { id: materialTypeId },
        select: { code: true },
      }),
    ]);

    // Validasi apakah kode tersedia
    if (!cat?.code || !itemCat?.code || !itemName?.code || !mat?.code) {
      throw new ApiError(
        "Salah satu master data belum memiliki 'code'. Harap update master data terlebih dahulu.",
        400,
      );
    }

    // 3. Buat prefix dari nama produk (Logika 2 huruf awal)
    const words = productName.trim().split(/\s+/);
    let namePrefix = "";
    if (words.length >= 2) {
      namePrefix = (words[0][0] + words[1][0]).toUpperCase();
    } else if (words.length === 1 && words[0].length >= 2) {
      namePrefix = words[0].substring(0, 2).toUpperCase();
    } else {
      namePrefix = (words[0][0] + "X").toUpperCase();
    }

    // 4. Rangkai Base Prefix: CAT-ITEMCAT-NAME-MAT-PREFIX
    const basePrefix = `${cat.code}-${itemCat.code}-${itemName.code}-${mat.code}-${namePrefix}`;

    // 5. Cari nomor urut terakhir di database berdasarkan basePrefix
    const lastProduct = await this.prisma.product.findFirst({
      where: {
        sku: {
          startsWith: basePrefix,
        },
      },
      orderBy: {
        sku: "desc",
      },
      select: {
        sku: true,
      },
    });

    let nextSequence = 1;

    if (lastProduct && lastProduct.sku) {
      // Mengambil bagian nomor urut setelah prefix
      const numericPart = lastProduct.sku.replace(basePrefix, "");
      const lastNumber = parseInt(numericPart, 10);

      if (!isNaN(lastNumber)) {
        nextSequence = lastNumber + 1;
      }
    }

    // 6. Hasil Akhir (Contoh: ELE-LAP-MAC-ALU-MA0001)
    const newSku = `${basePrefix}${nextSequence.toString().padStart(4, "0")}`;

    return newSku;
  }

  async getTopSellingProducts(query?: {
    limit?: number;
    startDate?: string;
    endDate?: string;
  }) {
    const parsedLimit = Number(query?.limit ?? 5);
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(100, Math.max(1, Math.trunc(parsedLimit)))
      : 5;

    const dateFilter: any = {};

    if (query?.startDate || query?.endDate) {
      dateFilter.dateOrder = {};

      if (query.startDate) {
        dateFilter.dateOrder.gte = new Date(
          `${query.startDate}T00:00:00.000+07:00`,
        );
      }

      if (query.endDate) {
        const endDate = new Date(`${query.endDate}T00:00:00.000+07:00`);
        endDate.setUTCDate(endDate.getUTCDate() + 1);
        dateFilter.dateOrder.lt = endDate;
      }
    }

    const topSelling = await this.prisma.orderProduct.groupBy({
      by: ["productId"],
      _sum: { quantity: true },
      where: {
        order: {
          ...dateFilter,
          salesCategory: "SALES",
          status: { not: "CANCELLED" },
        },
      },
      orderBy: {
        _sum: { quantity: "desc" },
      },
      take: limit,
    });

    const productIds = topSelling.map((item) => item.productId);

    if (!productIds.length) return [];

    const [products, orderItems] = await Promise.all([
      this.prisma.product.findMany({
        where: { id: { in: productIds } },
        select: {
          id: true,
          name: true,
          sku: true,
          category: {
            select: { name_id: true },
          },
          images: {
            take: 1,
            orderBy: { isFeatured: "desc" },
            select: { url: true },
          },
        },
      }),
      this.prisma.orderProduct.findMany({
        where: {
          productId: { in: productIds },
          order: {
            ...dateFilter,
            salesCategory: "SALES",
            status: { not: "CANCELLED" },
          },
        },
        select: {
          productId: true,
          quantity: true,
          unitPrice: true,
        },
      }),
    ]);

    const revenueByProduct = new Map<string, number>();

    for (const item of orderItems) {
      const revenue = Number(item.unitPrice) * item.quantity;

      revenueByProduct.set(
        item.productId,
        (revenueByProduct.get(item.productId) ?? 0) + revenue,
      );
    }

    const productMap = new Map(
      products.map((product) => [product.id, product]),
    );

    return topSelling.map((item) => {
      const product = productMap.get(item.productId);
      const totalSold = item._sum.quantity ?? 0;

      let status = "Stable";
      if (totalSold > 100) status = "Trending";
      if (totalSold < 10) status = "Slow";

      return {
        id: item.productId,
        name: product?.name || "Unknown Product",
        sku: product?.sku || "-",
        category: product?.category?.name_id || "Uncategorized",
        sold: totalSold,
        revenue: revenueByProduct.get(item.productId) ?? 0,
        image: product?.images[0]?.url || null,
        status,
      };
    });
  }

  // === GET ALL PRODUCTS PUBLIC (DENGAN PENYESUAIAN HARGA LUAR NEGERI & PRICE TIERS) ===
  async getAllProductsPublic(query: {
    page?: number;
    take?: number;
    search?: string;
    categoryId?: string;
    category?: string;
    itemCategory?: string;
    itemName?: string;
    isCustom?: boolean | string;
    minPrice?: string;
    maxPrice?: string;
    attributes?: string;
    availability?: string;
    sort?: string;
    targetCurrency?: string;
    lang?: string;
  }) {
    const where: any = {
      potentialKey: null,
      isActive: true,
      category: { isActive: true },
    };
    const lang = query.lang || "id";

    if (query.search) {
      where.OR = [
        { name: { contains: query.search } },
        { name_en: { contains: query.search } },
        { sku: { contains: query.search } },
      ];
    }

    if (query.isCustom !== undefined) {
      where.isCustom =
        typeof query.isCustom === "string"
          ? query.isCustom === "true"
          : query.isCustom;
    }

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    } else if (query.category && query.category !== "all") {
      where.category = {
        isActive: true,
        OR: [
          { name_id: { equals: query.category } },
          { name_en: { equals: query.category } },
          { slug: { equals: query.category } },
        ],
      };
    }

    if (query.itemCategory && query.itemCategory !== "all") {
      where.itemCategory = {
        isActive: true,
        OR: [
          { name: { equals: query.itemCategory } },
          { slug: { equals: query.itemCategory } },
        ],
      };
    }

    if (query.itemName && query.itemName !== "all") {
      where.itemName = {
        isActive: true,
        OR: [
          { name: { equals: query.itemName } },
          { slug: { equals: query.itemName } },
        ],
      };
    }

    if (query.attributes) {
      try {
        const parsedAttrs = JSON.parse(query.attributes);
        for (const [attrName, attrValue] of Object.entries(parsedAttrs)) {
          if (attrValue && attrValue !== "all") {
            if (!where.AND) where.AND = [];
            where.AND.push({
              OR: [
                {
                  attributeValues: {
                    some: {
                      attributeValue: {
                        value: String(attrValue),
                        attribute: { name: attrName },
                      },
                    },
                  },
                },
                {
                  productVariants: {
                    some: {
                      attributeValues: {
                        some: {
                          attributeValue: {
                            value: String(attrValue),
                            attribute: { name: attrName },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            });
          }
        }
      } catch (error) {
        console.error("Gagal membaca filter attributes:", error);
      }
    }

    if (query.minPrice || query.maxPrice) {
      where.basePrice = {};
      if (query.minPrice) where.basePrice.gte = Number(query.minPrice);
      if (query.maxPrice) where.basePrice.lte = Number(query.maxPrice);
    }

    if (query.availability && query.availability !== "all") {
      if (query.availability === "in_stock") where.stock = { gt: 0 };
      else if (query.availability === "out_of_stock")
        where.stock = { equals: 0 };
    }

    let orderBy: any = { createdAt: "desc" };
    if (query.sort) {
      switch (query.sort) {
        case "newest":
          orderBy = { createdAt: "desc" };
          break;
        case "price_asc":
          orderBy = { basePrice: "asc" };
          break;
        case "price_desc":
          orderBy = { basePrice: "desc" };
          break;
        case "best_selling":
          break;
      }
    }

    const page = Number(query.page || 1);
    const take = Number(query.take || 6);

    const [count, rawData, appSetting] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        skip: (page - 1) * take,
        take: take,
        orderBy,
        include: {
          category: true,
          itemCategory: true,
          itemName: true,

          productVariants: firstTrackingVariantQuery,

          images: {
            take: 2,
            orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
          },

          orderProducts: {
            select: {
              quantity: true,
            },
          },

          priceTiers: {
            orderBy: {
              minQuantity: "asc",
            },
          },
        },
      }),
      this.prisma.appSetting.findFirst(),
    ]);

    let conversionRate = 1;
    let finalCurrency = "IDR";

    if (query.targetCurrency && query.targetCurrency !== "IDR") {
      try {
        const conversionResult = await this.currencyConversion.convertCurrency({
          fromCurrency: "IDR",
          toCurrency: query.targetCurrency,
          amount: 1,
        });

        conversionRate = conversionResult.rate;
        finalCurrency = query.targetCurrency;
      } catch (error) {
        console.error(
          "Gagal mengambil nilai tukar, harga akan fallback ke IDR",
          error,
        );
      }
    }

    const globalAdjuster = appSetting?.globalForeignPriceAdjuster || 0;
    const isForeignTransaction = finalCurrency !== "IDR";

    const formattedData = rawData.map((product) => {
      const totalSold = product.orderProducts.reduce(
        (sum, order) => sum + (order.quantity || 1),
        0,
      );

      let productName =
        lang === "en"
          ? product.name_en || product.name || "Unnamed Product"
          : product.name || product.name_en || "Produk Tanpa Nama";
      let categoryName = product.category?.name_id || "Uncategorized";
      if (lang === "en" && product.category?.name_en) {
        categoryName = product.category.name_en;
      }

      //  LOGIKA HARGA DAN MINIMUM PEMBELIAN
      const basePriceValue = Number(product.basePrice);
      let calculatedRegularPrice = basePriceValue;
      let calculatedBulkPrice = basePriceValue;
      let minOrderQty = 1;

      // Cek tier harga terendah (index 0 karena sudah di-order by minQuantity asc)
      if (product.priceTiers && product.priceTiers.length > 0) {
        const lowestTier = product.priceTiers[0];
        calculatedBulkPrice = Number(lowestTier.price);
        minOrderQty = lowestTier.minQuantity;
      }

      // Hitung kenaikan harga jika transaksi luar negeri
      if (isForeignTransaction) {
        const productAdjuster = product.foreignPriceAdjuster ?? 0;
        const activeAdjuster =
          productAdjuster !== 0 ? productAdjuster : globalAdjuster;

        calculatedRegularPrice =
          calculatedRegularPrice +
          calculatedRegularPrice * (activeAdjuster / 100);
        calculatedBulkPrice =
          calculatedBulkPrice + calculatedBulkPrice * (activeAdjuster / 100);
      }

      // ✨ UBAH 2: Menghapus fallback /images/placeholder.jpg dan mengembalikan null
      const imageUrl = product.images.length > 0 ? product.images[0].url : null;
      const nextImageUrl = product.images[1]?.url || null;
      const secondaryImage =
        nextImageUrl && nextImageUrl !== imageUrl ? nextImageUrl : null;

      return {
        id: product.id,
        ...buildProductTrackingFields(product),
        name: productName,
        image: imageUrl,
        secondaryImage,

        regularPrice: parseFloat(
          (calculatedRegularPrice * conversionRate).toFixed(2),
        ),
        bulkPrice: parseFloat(
          (calculatedBulkPrice * conversionRate).toFixed(2),
        ),
        minOrder: minOrderQty,

        currencyCode: finalCurrency,
        sold: totalSold,
        isCustom: product.isCustom,
        categoryId: product.categoryId,
        categoryName: categoryName,
        // itemCategoryName: product.itemCategory?.name || null,
        itemNameString: product.itemName?.name || null,
        slug: product.slug,
      };
    });

    const meta = this.pagination.generateMeta({ count, page, take });

    return { data: formattedData, meta };
  }

  // === GET BEST SELLER PRODUCTS (CLIENT HOME PAGE) ===
  async getBestSellerProducts(
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    try {
      const requestedCurrency = targetCurrency?.trim().toUpperCase() || "IDR";

      const requestedLang = lang?.trim().toLowerCase() || "id";

      // ==========================================
      // 1. GET TOP SELLING PRODUCTS
      // ==========================================
      const topSelling = await this.prisma.orderProduct.groupBy({
        by: ["productId"],
        _sum: { quantity: true },
        where: { product: { potentialKey: null } },
        orderBy: {
          _sum: { quantity: "desc" },
        },
        take: 6,
      });

      const productIds = topSelling.map((item) => item.productId);

      let rawProducts: any[] = [];

      const productInclude = {
        category: true,
        itemCategory: true,

        productVariants: firstTrackingVariantQuery,
        images: {
          take: 1,
          orderBy: [
            { isFeatured: "desc" as const },
            { sortOrder: "asc" as const },
          ],
        },
        priceTiers: {
          orderBy: { minQuantity: "asc" as const },
        },
        orderProducts: {
          select: { quantity: true },
        },
      };

      if (productIds.length > 0) {
        rawProducts = await this.prisma.product.findMany({
          where: {
            id: { in: productIds },
            potentialKey: null,
            isActive: true,
            category: { isActive: true },
          },
          include: productInclude,
        });
      }

      // Fallback jika tidak ada produk bestseller aktif.
      if (rawProducts.length === 0) {
        rawProducts = await this.prisma.product.findMany({
          where: {
            potentialKey: null,
            isActive: true,
            category: { isActive: true },
          },
          take: 6,
          orderBy: { createdAt: "desc" },
          include: productInclude,
        });
      }

      // ==========================================
      // 2. GET GLOBAL FOREIGN PRICE ADJUSTER
      // ==========================================
      const appSetting = await this.prisma.appSetting.findFirst();

      const globalAdjuster = Number(
        appSetting?.globalForeignPriceAdjuster ?? 0,
      );

      // ==========================================
      // 3. CURRENCY CONVERSION
      // ==========================================
      let conversionRate = 1;
      let finalCurrency = "IDR";

      if (requestedCurrency !== "IDR") {
        try {
          const conversionResult =
            await this.currencyConversion.convertCurrency({
              fromCurrency: "IDR",
              toCurrency: requestedCurrency,
              amount: 1,
            });

          if (
            !Number.isFinite(conversionResult.rate) ||
            conversionResult.rate <= 0
          ) {
            throw new Error("Invalid currency conversion rate");
          }

          conversionRate = conversionResult.rate;
          finalCurrency = requestedCurrency;
        } catch (error) {
          console.error("[BestSeller] Currency conversion failed:", error);

          conversionRate = 1;
          finalCurrency = "IDR";
        }
      }

      const isForeignTransaction = finalCurrency !== "IDR";

      // ==========================================
      // 4. FORMAT PRODUCT DATA
      // ==========================================
      const formattedData = rawProducts.map((product) => {
        const totalSold = product.orderProducts.reduce(
          (sum: number, order: any) => sum + (order.quantity || 0),
          0,
        );

        // Product translation
        const productName =
          requestedLang === "en"
            ? product.name_en || product.name || "Unnamed Product"
            : product.name || product.name_en || "Produk Tanpa Nama";

        // Category translation
        const categoryName =
          requestedLang === "en"
            ? product.category?.name_en || product.category?.name_id || ""
            : product.category?.name_id || product.category?.name_en || "";

        // ==========================================
        // 5. BASE PRICE AND BULK PRICE
        // ==========================================
        const basePriceValue = Number(product.basePrice);

        let calculatedRegularPrice = basePriceValue;
        let calculatedBulkPrice = basePriceValue;
        let minOrder = 1;

        if (product.priceTiers && product.priceTiers.length > 0) {
          // Pertahankan aturan sebelumnya:
          // bulk price diambil dari tier berharga terendah.
          const cheapestTier = [...product.priceTiers].sort(
            (a, b) => Number(a.price) - Number(b.price),
          )[0];

          calculatedBulkPrice = Number(cheapestTier.price);
          minOrder = cheapestTier.minQuantity;
        }

        // ==========================================
        // 6. FOREIGN PRICE ADJUSTER
        // ==========================================
        if (isForeignTransaction) {
          const productAdjuster = Number(product.foreignPriceAdjuster ?? 0);

          const activeAdjuster =
            productAdjuster !== 0 ? productAdjuster : globalAdjuster;

          const adjusterMultiplier = 1 + activeAdjuster / 100;

          calculatedRegularPrice *= adjusterMultiplier;
          calculatedBulkPrice *= adjusterMultiplier;
        }

        // ==========================================
        // 7. CONVERT FROM IDR TO TARGET CURRENCY
        // ==========================================
        const regularPrice = Number(
          (calculatedRegularPrice * conversionRate).toFixed(2),
        );

        const bulkPrice = Number(
          (calculatedBulkPrice * conversionRate).toFixed(2),
        );

        const imageUrl =
          product.images.length > 0 ? product.images[0].url : null;

        return {
          id: product.id,
          ...buildProductTrackingFields(product),
          name: productName,
          slug: product.slug,
          image: imageUrl,

          regularPrice,
          bulkPrice,
          minOrder,

          // PENTING: FRONTEND MEMBUTUHKAN FIELD INI
          currencyCode: finalCurrency,

          sold: totalSold,
          isCustom: product.isCustom,
          categoryName,

          // Informasi tambahan untuk debug/integrasi
          // Tidak wajib ditampilkan pada card.
          // conversionRate tetap bisa diambil dari API
          // currency khusus jika dibutuhkan.
        };
      });

      formattedData.sort((a, b) => b.sold - a.sold);

      return {
        success: true,
        data: formattedData,
      };
    } catch (error) {
      console.error("[BestSeller] Failed to get best seller products:", error);

      throw new ApiError("Gagal mengambil produk best seller", 500);
    }
  }

  // === GET PRODUCT BY SLUG (PUBLIC / CLIENT PAGE) ===
  async getProductBySlugPublic(
    slug: string,
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    try {
      const product = await this.prisma.product.findUnique({
        where: { slug },
        include: {
          materialType: true,
          category: true,
          itemCategory: true,
          seo: true,
          images: {
            orderBy: { sortOrder: "asc" },
            include: { mockupAreas: true },
          },
          videos: { orderBy: { sortOrder: "asc" } },
          productVariants: {
            orderBy: trackingVariantOrderBy,
            include: {
              images: { orderBy: { isFeatured: "desc" } },
              priceTiers: { orderBy: { minQuantity: "asc" } },
              attributeValues: {
                include: {
                  attributeValue: { include: { attribute: true } },
                },
              },
            },
          },
          priceTiers: { orderBy: { minQuantity: "asc" } },
          orderProducts: { select: { quantity: true } },
          attributeValues: {
            include: { attributeValue: true, attribute: true },
          },
        },
      });
      if (
        !product ||
        product.potentialKey ||
        !product.isActive ||
        (product.category && !product.category.isActive)
      ) {
        throw new ApiError("Product not found", 404);
      }
      // If materialType is inactive, don't expose it to client
      if (product.materialType && !product.materialType.isActive) {
        (product as any).materialType = null;
      }
      this.injectLegacyMockupArea(product);
      let conversionRate = 1;
      if (targetCurrency && targetCurrency !== "IDR") {
        try {
          const conversionResult =
            await this.currencyConversion.convertCurrency({
              fromCurrency: "IDR",
              toCurrency: targetCurrency,
              amount: 1,
            });
          conversionRate = conversionResult.rate;
          const appSetting = await this.prisma.appSetting.findFirst();
          const globalAdjuster = appSetting?.globalForeignPriceAdjuster
            ? Number(appSetting.globalForeignPriceAdjuster)
            : 0;
          const productAdjuster =
            product.foreignPriceAdjuster !== null &&
            product.foreignPriceAdjuster !== undefined
              ? Number(product.foreignPriceAdjuster)
              : 0;
          const effectiveAdjuster =
            productAdjuster > 0 ? productAdjuster : globalAdjuster;
          if (effectiveAdjuster > 0) {
            conversionRate = conversionRate * (1 + effectiveAdjuster / 100);
          }
          // console.log(
          //   `[CURRENCY ADJUSTMENT] Slug: ${slug}, Target: ${targetCurrency}`,
          // );
          // console.log(` - Original rate: ${conversionResult.rate}`);
          // console.log(` - Global adjuster: ${globalAdjuster}%`);
          // console.log(` - Product adjuster: ${productAdjuster}%`);
          // console.log(` - Effective adjuster: ${effectiveAdjuster}%`);
          console.log(` - Final rate (adjusted): ${conversionRate}`);
        } catch (error) {
          console.error(
            "Gagal mengambil nilai tukar untuk detail produk, fallback ke IDR",
            error,
          );
        }
      }
      let productName = product.name;
      if (lang === "en") {
        productName = product.name_en || product.name || "Unnamed Product";
      } else {
        productName = product.name || product.name_en || "Produk Tanpa Nama";
      }
      const productDescription =
        lang === "en" && product.description_en
          ? product.description_en
          : product.description;
      const totalSold = product.orderProducts.reduce(
        (sum, order) => sum + (order.quantity || 1),
        0,
      );
      const combinedMedia: any[] = [];
      if (product.images && product.images.length > 0) {
        product.images.forEach((img) => {
          combinedMedia.push({
            id: img.id,
            type: "image",
            url: img.url,
            mockupAreas: img.mockupAreas || [],
            altText: img.altText,
            mockupSideName: img.mockupSideName,
            printPositionValueId: img.printPositionValueId,
            attributeValueId: img.attributeValueId,
            printSideValueId: img.printSideValueId,
            isFeatured: img.isFeatured || false,
            colorMaskUrl: img.colorMaskUrl,
            sortOrder: img.sortOrder ?? 0,
          });
        });
      }
      if (product.videos && product.videos.length > 0) {
        product.videos.forEach((vid) => {
          combinedMedia.push({
            id: vid.id,
            type: "video",
            url: vid.url,
            isFeatured: vid.isFeatured || false,
            attributeValueId: vid.attributeValueId || null,
            sortOrder: vid.sortOrder ?? 0,
          });
        });
      }
      if (combinedMedia.length === 0) {
        combinedMedia.push({
          id: "placeholder",
          type: "image",
          url: "/images/placeholder.jpg",
          mockupAreas: [],
        });
      }
      const formattedVariants = product.productVariants.map((v) => {
        const vWeight = v.weight ?? product.weight;
        const vWidth = v.width ?? product.width;
        const vHeight = v.height ?? product.height;
        const vLength = v.length ?? product.length;
        const vDimensionParts = [vLength, vWidth, vHeight].filter(
          (val) => val !== null && val !== undefined,
        );
        const vDimensionsString =
          vDimensionParts.length > 0
            ? `${vDimensionParts.join(" x ")} cm`
            : "-";
        const attributes = v.attributeValues
          .map((av) => ({
            name:
              lang === "en"
                ? av.attributeValue.attribute?.name_en?.trim() ||
                  av.attributeValue.attribute?.name ||
                  ""
                : av.attributeValue.attribute?.name || "",
            value:
              lang === "en"
                ? av.attributeValue.value_en?.trim() ||
                  av.attributeValue.value ||
                  ""
                : av.attributeValue.value || "",
            attributeValueId: av.attributeValueId,
            attributePosition: av.attributeValue.attribute?.position ?? 0,
            valuePosition: av.attributeValue.position ?? 0,
            type: av.attributeValue.attribute?.type || "TEXT",
            parentValueId: av.attributeValue.attribute?.parentValueId || null,
          }))
          .sort((a, b) =>
            a.attributePosition !== b.attributePosition
              ? a.attributePosition - b.attributePosition
              : a.valuePosition - b.valuePosition,
          );
        const trackingPriceIdr = resolveProductTrackingPriceIdr(product, v);

        const rawVariantPrice = v.price ? Number(v.price) : null;
        const convertedVariantPrice =
          rawVariantPrice !== null
            ? parseFloat((rawVariantPrice * conversionRate).toFixed(2))
            : null;

        const rawVariantPriceAir = v.priceAir ? Number(v.priceAir) : null;
        const convertedVariantPriceAir =
          rawVariantPriceAir !== null
            ? parseFloat((rawVariantPriceAir * conversionRate).toFixed(2))
            : null;

        const mapTier = (tier: any) => {
          let label = "";
          if (tier.maxQuantity) {
            label = `${tier.minQuantity} - ${tier.maxQuantity} pcs`;
          } else {
            label = `≥ ${tier.minQuantity} pcs`;
          }

          const convertedTierPrice = parseFloat(
            (Number(tier.price) * conversionRate).toFixed(2),
          );

          return {
            minQty: tier.minQuantity,
            maxQty: tier.maxQuantity,
            pricePerPcs: convertedTierPrice,
            label: label,
          };
        };

        const variantTiersSea = (v.priceTiers || []).filter(
          (tier: any) => !tier.freightMode || tier.freightMode === "SEA",
        );
        const variantTiersAir = (v.priceTiers || []).filter(
          (tier: any) => tier.freightMode === "AIR",
        );

        const formattedVariantTiers = variantTiersSea.map(mapTier);
        const formattedVariantTiersAir = variantTiersAir.map(mapTier);

        return {
          id: v.id,
          name: v.variantName || v.sku,
          price: convertedVariantPrice,
          priceAir: convertedVariantPriceAir,
          trackingPriceIdr,
          sku: v.sku,
          stock: v.stock || 0,
          rawWeight: vWeight,
          width: vWidth,
          height: vHeight,
          length: vLength,
          weightString: vWeight ? `${vWeight} gram` : "-",
          dimensionsString: vDimensionsString,
          attributes,
          minimumOrderQuantity: resolveMinimumOrderQuantity(
            product.priceTiers,
            v.priceTiers,
          ),
          minimumOrderQuantityAir: resolveMinimumOrderQuantity(
            product.priceTiers,
            v.priceTiers,
            true,
          ),
          priceTiers: formattedVariantTiers,
          priceTiersAir: formattedVariantTiersAir,
          images: v.images.map((img) => ({
            id: img.id,
            type: "image" as const,
            url: img.url,
            mockupAreas: [],
            isFeatured: img.isFeatured || false,
          })),
        };
      });
      const dimensionParts = [
        product.length,
        product.width,
        product.height,
      ].filter((val) => val !== null && val !== undefined);
      const dimensionsString =
        dimensionParts.length > 0 ? `${dimensionParts.join(" x ")} cm` : "-";

      const mapProductTier = (tier: any) => {
        let label = "";
        if (tier.maxQuantity) {
          label = `${tier.minQuantity} - ${tier.maxQuantity} pcs`;
        } else {
          label = `≥ ${tier.minQuantity} pcs`;
        }
        const convertedTierPrice = parseFloat(
          (Number(tier.price) * conversionRate).toFixed(2),
        );
        return {
          minQty: tier.minQuantity,
          maxQty: tier.maxQuantity,
          pricePerPcs: convertedTierPrice,
          label: label,
        };
      };

      const productTiersSea = (product.priceTiers || []).filter(
        (t: any) => !t.freightMode || t.freightMode === "SEA",
      );
      const productTiersAir = (product.priceTiers || []).filter(
        (t: any) => t.freightMode === "AIR",
      );

      let formattedTiers = productTiersSea.map(mapProductTier);
      let formattedTiersAir = productTiersAir.map(mapProductTier);

      const convertedBasePrice = parseFloat(
        (Number(product.basePrice) * conversionRate).toFixed(2),
      );
      const convertedBasePriceAir =
        product.basePriceAir !== null && product.basePriceAir !== undefined
          ? parseFloat(
              (Number(product.basePriceAir) * conversionRate).toFixed(2),
            )
          : null;

      if (formattedTiers.length === 0) {
        const minimum = resolveMinimumOrderQuantity(product.priceTiers);
        formattedTiers.push({
          minQty: minimum,
          maxQty: null,
          pricePerPcs: convertedBasePrice,
          label: `${minimum}+ pcs`,
        });
      }
      if (formattedTiersAir.length === 0 && convertedBasePriceAir !== null) {
        const minimum = resolveMinimumOrderQuantity(
          product.priceTiers,
          [],
          true,
        );
        formattedTiersAir.push({
          minQty: minimum,
          maxQty: null,
          pricePerPcs: convertedBasePriceAir,
          label: `${minimum}+ pcs`,
        });
      }
      // =====================================================
      // PRODUCT ATTRIBUTES - DATABASE TRANSLATION
      // =====================================================

      const attributeValuesFormatted = product.attributeValues.map((av) => {
        const attributeName =
          lang === "en"
            ? av.attribute?.name_en?.trim() || av.attribute?.name || ""
            : av.attribute?.name || "";

        const attributeValue =
          lang === "en"
            ? av.attributeValue?.value_en?.trim() ||
              av.attributeValue?.value ||
              ""
            : av.attributeValue?.value || "";

        return {
          id: av.id,
          attributeId: av.attributeId,
          attributeValueId: av.attributeValueId,

          priceModifier: av.priceModifier
            ? parseFloat((Number(av.priceModifier) * conversionRate).toFixed(2))
            : 0,

          weight: av.weight ? Number(av.weight) : null,
          width: av.width ? Number(av.width) : null,
          height: av.height ? Number(av.height) : null,
          length: av.length ? Number(av.length) : null,

          value: attributeValue,
          attributeName,

          attributeType: av.attribute?.type || "TEXT",
          attributePosition: av.attribute?.position ?? 0,
          valuePosition: av.attributeValue?.position ?? 0,
          parentValueId: av.attribute?.parentValueId || null,
        };
      });
      const attributeValuesSorted = attributeValuesFormatted
        .sort((a, b) =>
          a.attributePosition !== b.attributePosition
            ? a.attributePosition - b.attributePosition
            : a.valuePosition - b.valuePosition,
        )
        .map(({ attributePosition, valuePosition, ...rest }) => rest);

      const productSeo = product.seo;
      const isEnglish = lang === "en";

      const seo = productSeo
        ? {
            metaTitle: isEnglish
              ? productSeo.metaTitleEn?.trim() ||
                productSeo.metaTitleId?.trim() ||
                null
              : productSeo.metaTitleId?.trim() || null,
            metaDescription: isEnglish
              ? productSeo.metaDescriptionEn?.trim() ||
                productSeo.metaDescriptionId?.trim() ||
                null
              : productSeo.metaDescriptionId?.trim() || null,
            keywords: isEnglish
              ? productSeo.keywordsEn?.trim() ||
                productSeo.keywordsId?.trim() ||
                null
              : productSeo.keywordsId?.trim() || null,
            canonicalUrl: isEnglish
              ? productSeo.canonicalUrlEn?.trim() || null
              : productSeo.canonicalUrlId?.trim() || null,
            ogTitle: isEnglish
              ? productSeo.ogTitleEn?.trim() ||
                productSeo.ogTitleId?.trim() ||
                null
              : productSeo.ogTitleId?.trim() || null,
            ogDescription: isEnglish
              ? productSeo.ogDescriptionEn?.trim() ||
                productSeo.ogDescriptionId?.trim() ||
                null
              : productSeo.ogDescriptionId?.trim() || null,
            ogImage: productSeo.ogImage?.trim() || null,
            structuredData: isEnglish
              ? productSeo.structuredDataEn?.trim() ||
                productSeo.structuredDataId?.trim() ||
                null
              : productSeo.structuredDataId?.trim() || null,
          }
        : null;

      // ==========================================
      // GTM / GA4 TRACKING PRICE - ORIGINAL IDR
      // ==========================================

      const trackingBasePriceIdr = resolveProductTrackingPriceIdr(product);

      return {
        id: product.id,
        name: productName,
        sku: product.sku,
        slug: product.slug,
        categoryId: product.categoryId,
        itemCategoryEn: product.category?.name_en?.trim() || null,
        itemCategoryName: product.itemCategory?.name?.trim() || null,
        trackingBasePriceIdr,
        basePrice: convertedBasePrice,
        basePriceAir: convertedBasePriceAir,
        availableFreightModes: product.availableFreightModes || "SEA",
        showFreightSelector: product.showFreightSelector ?? false,
        currencyCode: targetCurrency,
        foreignPriceAdjuster: product.foreignPriceAdjuster || 0,
        category:
          lang === "en" && product.category?.name_en
            ? product.category.name_en
            : product.category?.name_id || "Uncategorized",
        sold: totalSold,
        media: combinedMedia,
        variants: formattedVariants,
        minimumOrderQuantity: resolveMinimumOrderQuantity(product.priceTiers),
        minimumOrderQuantityAir: resolveMinimumOrderQuantity(
          product.priceTiers,
          [],
          true,
        ),
        priceTiers: formattedTiers,
        priceTiersAir: formattedTiersAir,
        description: productDescription || "",
        weight: product.weight ? `${product.weight} gram` : "-",
        dimensions: dimensionsString,
        rawWeight: product.weight,
        width: product.width,
        height: product.height,
        length: product.length,
        materialType: product.materialType?.name || "-",
        stock: product.isCustom
          ? formattedVariants.reduce((a, b) => a + b.stock, 0)
          : product.stock,
        isCustom: product.isCustom,
        isMadeByOrder: product.isMadeByOrder,
        whatsappNumber: "6281234567890",
        accessories: [],
        mockupAreaX: product.mockupAreaX,
        mockupAreaY: product.mockupAreaY,
        mockupAreaWidth: product.mockupAreaWidth,
        mockupAreaHeight: product.mockupAreaHeight,
        isMultiFace: product.isMultiFace,
        mockupFrontImageId: product.mockupFrontImageId,
        mockupBackImageId: product.mockupBackImageId,
        colorMockupTrigger: product.colorMockupTrigger,
        attributeValues: attributeValuesSorted,
        seo,
      };
    } catch (error) {
      console.error(`❌ Error fetching product by slug (${slug}):`, error);
      throw error;
    }
  }

  // === GET RELATED PRODUCTS (PUBLIC, MULTI-CURRENCY) ===
  async getRelatedProducts(
    slug: string,
    targetCurrency: string = "IDR",
    lang: string = "id",
  ) {
    try {
      const requestedCurrency = targetCurrency?.trim().toUpperCase() || "IDR";

      const requestedLang = lang?.trim().toLowerCase() || "id";

      // ==========================================
      // 1. GET TARGET PRODUCT
      // ==========================================
      const targetProduct = await this.prisma.product.findUnique({
        where: { slug },
        select: {
          id: true,
          categoryId: true,
          potentialKey: true,
        },
      });

      if (!targetProduct || targetProduct.potentialKey) {
        throw new ApiError("Product not found", 404);
      }

      // ==========================================
      // 2. GET RELATED PRODUCTS & APP SETTINGS
      // ==========================================
      const [relatedRaw, appSetting] = await Promise.all([
        this.prisma.product.findMany({
          where: {
            categoryId: targetProduct.categoryId,
            id: { not: targetProduct.id },
            potentialKey: null,
            isActive: true,
            category: { isActive: true },
          },
          take: 10,
          orderBy: { createdAt: "desc" },
          include: {
            category: true,
            itemCategory: true,

            productVariants: firstTrackingVariantQuery,
            images: {
              take: 1,
              orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }],
            },
            priceTiers: {
              orderBy: {
                minQuantity: "asc",
              },
            },
          },
        }),
        this.prisma.appSetting.findFirst(),
      ]);

      const globalAdjuster = Number(
        appSetting?.globalForeignPriceAdjuster ?? 0,
      );

      // ==========================================
      // 3. CONVERT CURRENCY
      // ==========================================
      let conversionRate = 1;
      let finalCurrency = "IDR";

      if (requestedCurrency !== "IDR" && relatedRaw.length > 0) {
        try {
          const conversionResult =
            await this.currencyConversion.convertCurrency({
              fromCurrency: "IDR",
              toCurrency: requestedCurrency,
              amount: 1,
            });

          if (
            !Number.isFinite(conversionResult.rate) ||
            conversionResult.rate <= 0
          ) {
            throw new Error("Invalid currency conversion rate");
          }

          conversionRate = conversionResult.rate;
          finalCurrency = requestedCurrency;
        } catch (error) {
          console.error("[RelatedProducts] Currency conversion failed:", error);

          conversionRate = 1;
          finalCurrency = "IDR";
        }
      }

      const isForeignTransaction = finalCurrency !== "IDR";

      // ==========================================
      // 4. FORMAT RELATED PRODUCTS
      // ==========================================
      const formattedRelated = relatedRaw.map((product) => {
        const basePriceValue = Number(product.basePrice);

        let calculatedRegularPrice = basePriceValue;
        let calculatedBulkPrice = basePriceValue;
        let minOrder = 1;

        // Mengikuti aturan Best Seller:
        // gunakan tier dengan harga paling rendah.
        if (product.priceTiers && product.priceTiers.length > 0) {
          const cheapestTier = [...product.priceTiers].sort(
            (a, b) => Number(a.price) - Number(b.price),
          )[0];

          calculatedBulkPrice = Number(cheapestTier.price);

          minOrder = cheapestTier.minQuantity;
        }

        // ======================================
        // FOREIGN PRICE ADJUSTER
        // ======================================
        if (isForeignTransaction) {
          const productAdjuster = Number(product.foreignPriceAdjuster ?? 0);

          const activeAdjuster =
            productAdjuster !== 0 ? productAdjuster : globalAdjuster;

          const multiplier = 1 + activeAdjuster / 100;

          calculatedRegularPrice *= multiplier;
          calculatedBulkPrice *= multiplier;
        }

        // ======================================
        // CONVERT IDR -> TARGET CURRENCY
        // ======================================
        const regularPrice = Number(
          (calculatedRegularPrice * conversionRate).toFixed(2),
        );

        const bulkPrice = Number(
          (calculatedBulkPrice * conversionRate).toFixed(2),
        );

        // ======================================
        // LANGUAGE
        // ======================================
        const productName =
          requestedLang === "en"
            ? product.name_en || product.name || "Unnamed Product"
            : product.name || product.name_en || "Produk Tanpa Nama";

        // ======================================
        // IMAGE
        // ======================================
        const imageUrl =
          product.images.length > 0 ? product.images[0].url : null;

        return {
          id: product.id,
          ...buildProductTrackingFields(product),

          name: productName,
          slug: product.slug,
          image: imageUrl,

          regularPrice,
          bulkPrice,
          minOrder,

          // PENTING: dikirim ke frontend.
          currencyCode: finalCurrency,

          isCustom: product.isCustom,
        };
      });

      return formattedRelated;
    } catch (error) {
      console.error(`[RelatedProducts] Error for slug (${slug}):`, error);

      throw error;
    }
  }

  async getProductFilterOptions(lang: string = "id") {
    const categories = await this.prisma.productCategory.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name_id: true,
        name_en: true,
        slug: true,
        itemCategories: {
          where: { isActive: true },
          select: {
            id: true,
            name: true,
            slug: true,
            itemNames: {
              where: { isActive: true },
              select: { id: true, name: true, slug: true },
              orderBy: { name: "asc" },
            },
          },
          orderBy: { name: "asc" },
        },
      },
      orderBy: { name_id: "asc" },
    });

    const attributes = await this.prisma.attribute.findMany({
      include: {
        values: { select: { id: true, value: true } },
      },
    });

    return {
      categories: categories.map((c) => {
        const finalCategoryName =
          lang === "en" && c.name_en ? c.name_en : c.name_id;

        return {
          label: finalCategoryName,
          value: c.slug,
          id: c.id,
          name_en: c.name_en,
          itemCategories: c.itemCategories.map((ic) => ({
            label: ic.name,
            value: ic.slug,
            id: ic.id,
            itemNames: ic.itemNames.map((inm) => ({
              label: inm.name,
              value: inm.slug,
              id: inm.id,
            })),
          })),
        };
      }),
      attributes: attributes.map((attr) => ({
        name: attr.name,
        options: attr.values.map((v) => ({ label: v.value, value: v.value })),
      })),
    };
  }

  async syncMockupAreas(imageId: string, data: { mockupAreas: any[] }) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Verify that the image exists
      const image = await tx.productImage.findUnique({
        where: { id: imageId },
        include: {
          product: {
            include: {
              images: {
                orderBy: { isFeatured: "desc" },
              },
            },
          },
        },
      });

      if (!image) {
        throw new ApiError("Product image not found", 404);
      }

      // 2. Delete existing mockup areas for this image
      await tx.productImageMockupArea.deleteMany({
        where: { productImageId: imageId },
      });

      // 3. Create new mockup areas
      if (data.mockupAreas && data.mockupAreas.length > 0) {
        await tx.productImageMockupArea.createMany({
          data: data.mockupAreas.map((area: any) => ({
            productImageId: imageId,
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
            label: area.label,
            description: area.description || null,
            physicalWidth: area.physicalWidth ?? null,
            physicalHeight: area.physicalHeight ?? null,
            unit: area.unit ?? "cm",
            rotation: area.rotation ?? 0,
          })),
        });
      }

      // 4. Retrieve updated mockup areas of all product images to find the featured one
      const productImages = await tx.productImage.findMany({
        where: { productId: image.productId },
        include: { mockupAreas: true },
        orderBy: { isFeatured: "desc" },
      });

      // Find the first image with mockup areas (preferring featured image)
      const featuredImg =
        productImages.find(
          (img) => img.isFeatured && img.mockupAreas.length > 0,
        ) || productImages.find((img) => img.mockupAreas.length > 0);

      const firstArea = featuredImg?.mockupAreas?.[0];

      // 5. Update legacy fields on Product
      await tx.product.update({
        where: { id: image.productId },
        data: {
          mockupAreaX: firstArea ? firstArea.x : null,
          mockupAreaY: firstArea ? firstArea.y : null,
          mockupAreaWidth: firstArea ? firstArea.width : null,
          mockupAreaHeight: firstArea ? firstArea.height : null,
        },
      });

      // Return the updated list of mockup areas for this image
      return tx.productImageMockupArea.findMany({
        where: { productImageId: imageId },
        orderBy: { createdAt: "asc" },
      });
    });
  }

  /**
   * Translate product name to English using DeepL.
   *
   * Mempertahankan Item Name sebagai prefix,
   * dan hanya menerjemahkan bagian suffix produk.
   *
   * Prioritas:
   * 1. Pertahankan Item Name apa adanya.
   * 2. Translate suffix menggunakan DeepL.
   * 3. Jika DeepL gagal, return null.
   */
  public async translateProductNameWithItemName(
    productName: string,
    itemNameId?: string | null,
    cachedItemName?: string | null,
  ): Promise<string | null> {
    if (!productName?.trim()) return null;

    let prefix = "";
    let textToTranslate = productName.trim();

    try {
      // =====================================================
      // 1. GET ITEM NAME
      // =====================================================

      let itemNameString = cachedItemName?.trim() || "";

      if (!itemNameString && itemNameId) {
        const itemData = await this.prisma.itemName.findUnique({
          where: { id: itemNameId },
          select: { name: true },
        });

        itemNameString = itemData?.name?.trim() || "";
      }

      // =====================================================
      // 2. DETECT AND PRESERVE PREFIX
      // =====================================================

      if (itemNameString) {
        const escapedItem = itemNameString.replace(
          /[.*+?^${}()|[\]\\\/]/g,
          "\\$&",
        );

        const regex = new RegExp(
          `^${escapedItem}(?:\\s*[-–:]?\\s+|\\s*$)`,
          "i",
        );

        if (regex.test(textToTranslate)) {
          prefix = itemNameString;

          textToTranslate = textToTranslate.replace(regex, "").trim();
        }
      }

      // =====================================================
      // 3. TRANSLATE SUFFIX WITH DEEPL
      // =====================================================

      if (!textToTranslate) {
        return prefix || productName.trim();
      }

      const translatedSuffix = await translateWithDeepL(textToTranslate);

      if (!translatedSuffix?.trim()) {
        return null;
      }

      // =====================================================
      // 4. COMBINE PREFIX + TRANSLATED SUFFIX
      // =====================================================

      return prefix
        ? `${prefix} ${translatedSuffix.trim()}`
        : translatedSuffix.trim();
    } catch (error) {
      console.warn("⚠️ DeepL gagal menerjemahkan nama produk:", error);

      return null;
    }
  }

  /**
   * Translate product description to English using DeepL.
   *
   * Mendukung deskripsi HTML dari rich-text editor.
   */
  public async translateProductDescription(
    description?: string | null,
  ): Promise<string | null> {
    if (!description?.trim()) return null;

    try {
      const translated = await translateWithDeepL(
        description,
        true, // HTML mode untuk rich-text content
      );

      return translated?.trim() || null;
    } catch (error) {
      console.warn("⚠️ DeepL gagal menerjemahkan deskripsi produk:", error);

      return null;
    }
  }
  private injectLegacyMockupArea(product: any) {
    if (!product) return product;

    if (product.mockupAreaX === null || product.mockupAreaX === undefined) {
      if (product.images && product.images.length > 0) {
        const featuredImg =
          product.images.find((img: any) => img.isFeatured) ||
          product.images[0];

        if (
          featuredImg &&
          featuredImg.mockupAreas &&
          featuredImg.mockupAreas.length > 0
        ) {
          const firstArea = featuredImg.mockupAreas[0];
          product.mockupAreaX = firstArea.x;
          product.mockupAreaY = firstArea.y;
          product.mockupAreaWidth = firstArea.width;
          product.mockupAreaHeight = firstArea.height;
        }
      }
    }
    return product;
  }
}
