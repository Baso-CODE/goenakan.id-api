import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";

export const potentialProductSelect = {
  id: true, name: true, sku: true, categoryId: true, uom: true,
  category: { select: { id: true, name_id: true } },
} satisfies Prisma.ProductSelect;

export function normalizePotentialName(value: string) {
  const name = value.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (!name || name.length > 191 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new ApiError("Nama Potential Product harus 1–191 karakter yang valid.", 400);
  }
  return name;
}

export function potentialKey(categoryId: string, name: string) {
  return createHash("sha256").update(JSON.stringify([categoryId, normalizePotentialName(name).toLowerCase()])).digest("hex");
}

type PotentialInput = { productId?: string | null; potentialProductId?: string; potentialCategoryId?: string };

export async function resolvePotentialProduct(tx: Prisma.TransactionClient, input: PotentialInput, name: string) {
  if (input.productId) {
    if (input.potentialProductId || input.potentialCategoryId) {
      throw new ApiError("Produk katalog tidak boleh memiliki referensi Potential Product.", 400);
    }
    return null;
  }
  const normalized = normalizePotentialName(name);
  if (input.potentialProductId) {
    const existing = await tx.product.findUnique({ where: { id: input.potentialProductId },
      select: { id: true, name: true, categoryId: true, potentialKey: true, isActive: true } });
    if (!existing?.potentialKey || existing.isActive ||
        potentialKey(existing.categoryId, normalized) !== existing.potentialKey ||
        (input.potentialCategoryId && input.potentialCategoryId !== existing.categoryId)) {
      throw new ApiError("Referensi Potential Product tidak sesuai. Pilih kembali produknya.", 400);
    }
    return existing.id;
  }
  if (!input.potentialCategoryId) throw new ApiError("Pilih kategori untuk setiap produk manual.", 400);
  const category = await tx.productCategory.findUnique({ where: { id: input.potentialCategoryId }, select: { id: true, isActive: true } });
  if (!category?.isActive) throw new ApiError("Kategori Potential Product tidak tersedia.", 400);
  const key = potentialKey(category.id, normalized);
  try {
    const product = await tx.product.upsert({
      where: { potentialKey: key },
      update: {},
      create: {
        potentialKey: key, name: normalized, categoryId: category.id,
        sku: "POT-" + key, slug: "potential-" + key, basePrice: 0,
        isActive: false, isCustom: false, isSample: false, stock: 0, uom: "pcs",
        currencyCode: null, exchangeRate: null, additionalFee: null,
      },
      select: { id: true, isActive: true },
    });
    if (product.isActive) throw new ApiError("Potential Product tidak valid (published).", 409);
    return product.id;
  } catch (error) {
    if (["P2002", "P2034"].includes((error as { code?: string })?.code ?? "")) {
      throw new ApiError("Potential Product sedang disimpan. Silakan ulangi Save.", 409);
    }
    throw error;
  }
}

export function assertPotentialSample(product: { potentialKey: string | null; isActive: boolean }, salesCategory: string | undefined, item: { variantId?: string | null; selectedAttributes?: unknown; price?: unknown }) {
  if (!product.potentialKey) return;
  if (product.isActive || salesCategory !== "SAMPLE") throw new ApiError("Potential Product hanya dapat digunakan pada Sample Order.", 400);
  if (item.variantId || (item.selectedAttributes && Object.keys(item.selectedAttributes).length)) throw new ApiError("Potential Product tidak memiliki varian atau atribut katalog.", 400);
  if (item.price == null || item.price === "" || !Number.isFinite(Number(item.price)) || Number(item.price) < 0) throw new ApiError("Isi harga Sample Product secara manual (nol diperbolehkan).", 400);
}

export function potentialSearchParams(query: { search?: unknown; page?: unknown }) {
  if (query.search !== undefined && (typeof query.search !== "string" || query.search.length > 191)) throw new ApiError("Pencarian Potential Product tidak valid.", 400);
  const page = query.page === undefined ? 1 : typeof query.page === "string" && /^\d+$/.test(query.page) ? Number(query.page) : NaN;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new ApiError("Halaman tidak valid.", 400);
  return { search: typeof query.search === "string" ? query.search.trim() : "", page };
}

export async function listPotentialProducts(tx: Prisma.TransactionClient, query: { search?: unknown; page?: unknown }) {
  const { search, page } = potentialSearchParams(query);
  const where: Prisma.ProductWhereInput = {
    potentialKey: { not: null }, isActive: false,
    ...(search ? { OR: [{ name: { contains: search } }, { sku: { contains: search } }] } : {}),
  };
  const total = await tx.product.count({ where });
  const items = await tx.product.findMany({ where, select: potentialProductSelect, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * 20, take: 20 });
  return { items, total, page, pageSize: 20 };
}
