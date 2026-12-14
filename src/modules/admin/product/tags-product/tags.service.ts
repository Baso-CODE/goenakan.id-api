import * as ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { injectable } from "tsyringe";

import { ApiError } from "../../../../utils/api-error";
import { SlugService } from "../../../../utils/genereateSlug";
import { PaginationService } from "../../../pagination/pagination.service";
import { PrismaService } from "../../../prisma/prisma.service";
import {
  CreateTagCategoryDTO,
  CreateTagDTO,
  UpdateTagCategoryDTO,
  UpdateTagDTO,
} from "./dto/tags.dto";

export interface TagExportQuery {
  startDate?: string;
  endDate?: string;
}

@injectable()
export class ProductTagService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pagination: PaginationService,
    private readonly slug: SlugService,
  ) {}

  // === GET ALL TAGS (WITH PAGINATION) ===
  async getAllTags(query: { page?: number; take?: number; search?: string }) {
    try {
      const page = Number(query.page) || 1;
      const take = Number(query.take) || 10;
      const skip = (page - 1) * take;

      const where: any = {};

      // === Search by name ===
      if (query.search) {
        where.name = {
          contains: query.search,
          // Opsional: tambahkan mode: "insensitive" jika database Anda PostgreSQL
          // mode: "insensitive"
        };
      }

      // === Total data untuk pagination ===
      const count = await this.prisma.tag.count({ where });

      // === Ambil data tag ===
      const data = await this.prisma.tag.findMany({
        where,
        skip,
        take,
        include: {
          categories: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: {
          createdAt: "desc", // Urutkan dari yang terbaru
        },
      });

      // === Metadata pagination ===
      const meta = this.pagination.generateMeta({
        count,
        page,
        take,
      });

      return {
        data,
        meta,
      };
    } catch (error) {
      console.error("❌ Error in Get All Tags:", error);
      throw new Error("Failed to fetch tags. See server log for details.");
    }
  }

  // === CREATE TAG ===
  async createTag(data: CreateTagDTO) {
    // Generate slug dari nama jika tidak dikirim dari DTO
    const tagSlug = data.slug ? data.slug : this.slug.create(data.name);

    // Cek apakah tag dengan nama atau slug yang sama sudah ada
    const existing = await this.prisma.tag.findFirst({
      where: {
        OR: [{ name: data.name }, { slug: tagSlug }],
      },
    });

    if (existing) {
      throw new ApiError("Tag name or slug already exists", 400);
    }

    const tag = await this.prisma.tag.create({
      data: {
        name: data.name,
        slug: tagSlug,
      },
    });

    return tag;
  }

  async createBulkTags(names: string[]) {
    const uniqueNames = Array.from(
      new Map(
        names
          .map((name) => name.trim())
          .filter(Boolean)
          .map((name) => [name.toLowerCase(), name]),
      ).values(),
    );

    if (uniqueNames.length === 0) {
      return [];
    }

    const existingTags = await this.prisma.tag.findMany();

    const existingNameMap = new Map(
      existingTags.map((tag) => [tag.name.toLowerCase(), tag]),
    );

    const newTagsToCreate = uniqueNames.filter(
      (name) => !existingNameMap.has(name.toLowerCase()),
    );

    if (newTagsToCreate.length > 0) {
      const newTagsData = newTagsToCreate.map((name) => ({
        name,
        slug: this.slug.create(name),
      }));

      await this.prisma.tag.createMany({
        data: newTagsData,
        skipDuplicates: true,
      });
    }

    const allTags = await this.prisma.tag.findMany();

    const requestedNames = new Set(
      uniqueNames.map((name) => name.toLowerCase()),
    );

    return allTags.filter((tag) => requestedNames.has(tag.name.toLowerCase()));
  }

  // === GET TAG BY ID ===
  async getTagById(id: string) {
    const tag = await this.prisma.tag.findUnique({
      where: { id },
    });
    if (!tag) throw new ApiError("Tag not found", 404);
    return tag;
  }

  // === UPDATE TAG ===
  async updateTag(id: string, data: Partial<UpdateTagDTO>) {
    const existing = await this.prisma.tag.findUnique({
      where: { id },
    });

    if (!existing) throw new ApiError("Tag not found", 404);

    // Update slug jika ada perubahan nama, kecuali DTO mengirim slug secara eksplisit
    let newSlug = existing.slug;
    if (data.slug) {
      newSlug = data.slug;
    } else if (data.name && data.name !== existing.name) {
      newSlug = this.slug.create(data.name);
    }

    // Pastikan tidak ada duplikasi jika name/slug diganti
    if (data.name && data.name !== existing.name) {
      const duplicate = await this.prisma.tag.findFirst({
        where: {
          id: { not: id },
          OR: [{ name: data.name }, { slug: newSlug }],
        },
      });
      if (duplicate)
        throw new ApiError(
          "Tag name or slug already taken by another tag",
          400,
        );
    }

    const updated = await this.prisma.tag.update({
      where: { id },
      data: {
        ...data,
        slug: newSlug,
      },
    });

    return updated;
  }

  // === HARD DELETE TAG ===
  async deleteTag(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.tag.findUnique({ where: { id } });
        if (!existing) throw new ApiError("Tag not found", 404);

        // Never silently detach a tag from articles, products or groups.
        const deleted = await tx.tag.deleteMany({
          where: {
            id,
            articles: { none: {} },
            products: { none: {} },
            categories: { none: {} },
          },
        });
        if (deleted.count !== 1) {
          throw new ApiError("Tag masih digunakan oleh produk, artikel, atau grup tag. Lepaskan relasinya terlebih dahulu.", 409);
        }
        return existing;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2003", "P2034"].includes(error.code)) {
        throw new ApiError("Relasi tag berubah atau masih digunakan. Muat ulang dan periksa kembali.", 409);
      }
      throw error;
    }
  }

  // === GET ALL TAGS LIST (NO PAGINATION, FOR DROPDOWN/SELECT) ===
  async getAllTagsList() {
    try {
      const tags = await this.prisma.tag.findMany({
        orderBy: {
          name: "asc",
        },
        select: {
          id: true,
          name: true,
          slug: true,
        },
      });
      return tags;
    } catch (error) {
      console.error("❌ Error in Get All Tags List:", error);
      throw new Error("Failed to fetch tags list. See server log for details.");
    }
  }

  // === EXPORT TO EXCEL ===
  async exportTagsToExcel(query: TagExportQuery, worksheetName = "Data Tags Product"): Promise<Buffer> {
    const { startDate, endDate } = query;

    // 1. MEMBANGUN KLAUSA WHERE PRISMA
    const where: any = {};

    // Filter by Date Range (createdAt)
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

    // 2. MENGAMBIL DATA DARI DATABASE
    const tags = await this.prisma.tag.findMany({
      where,
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });

    // 3. MEMBUAT WORKBOOK EXCEL DENGAN EXCELJS
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(worksheetName);

    // Menentukan Kolom (Headers)
    worksheet.columns = [
      { header: "ID", key: "id", width: 40 },
      { header: "Nama Tag", key: "name", width: 30 },
      { header: "Slug", key: "slug", width: 25 },
      { header: "Tanggal Dibuat", key: "createdAt", width: 25 },
    ];

    // Menambahkan Data Baris
    tags.forEach((tag) => {
      worksheet.addRow({
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
        createdAt: tag.createdAt.toLocaleString("id-ID", {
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
        fgColor: { argb: "003366" },
      };
      cell.alignment = { vertical: "middle", horizontal: "center" };
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return buffer as unknown as Buffer;
  }

  // ===============================================
  // TAG CATEGORIES (GROUPS) METHODS
  // ===============================================

  async getAllTagCategories() {
    try {
      const categories = await this.prisma.tagCategory.findMany({
        include: {
          tags: {
            orderBy: {
              name: "asc",
            },
          },
        },
        orderBy: {
          createdAt: "desc",
        },
      });
      return categories;
    } catch (error) {
      console.error("❌ Error in Get All Tag Categories:", error);
      throw new Error(
        "Failed to fetch tag categories. See server log for details.",
      );
    }
  }

  async getTagCategoryById(id: string) {
    try {
      const category = await this.prisma.tagCategory.findUnique({
        where: { id },
        include: {
          tags: true,
        },
      });

      if (!category) {
        throw new ApiError("Tag category not found", 404);
      }

      return category;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      console.error("❌ Error in Get Tag Category By Id:", error);
      throw new Error("Failed to fetch tag category.");
    }
  }

  async createTagCategory(data: CreateTagCategoryDTO) {
    const categorySlug = data.slug ? data.slug : this.slug.create(data.name);

    const category = await this.prisma.tagCategory.create({
      data: {
        name: data.name,
        slug: categorySlug,
        tags:
          data.tagIds && data.tagIds.length > 0
            ? {
                connect: data.tagIds.map((id) => ({ id })),
              }
            : undefined,
      },
      include: {
        tags: true,
      },
    });

    return category;
  }

  async updateTagCategory(id: string, data: UpdateTagCategoryDTO) {
    console.log("updateTagCategory received data:", JSON.stringify(data));
    // Cek keberadaan
    const existingCat = await this.prisma.tagCategory.findUnique({
      where: { id },
    });
    if (!existingCat) {
      throw new ApiError("Tag category not found", 404);
    }

    const tagSlug = data.name ? this.slug.create(data.name) : undefined;

    const category = await this.prisma.tagCategory.update({
      where: { id },
      data: {
        name: data.name,
        slug: tagSlug,
        tags: data.tagIds
          ? {
              set: data.tagIds.map((id) => ({ id })),
            }
          : undefined,
      },
      include: {
        tags: true,
      },
    });

    return category;
  }

  async deleteTagCategory(id: string) {
    const existingCat = await this.prisma.tagCategory.findUnique({
      where: { id },
    });
    if (!existingCat) {
      throw new ApiError("Tag category not found", 404);
    }

    await this.prisma.tagCategory.delete({
      where: { id },
    });

    return { message: "Tag category deleted successfully" };
  }
}
