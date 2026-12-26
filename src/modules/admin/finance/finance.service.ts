import { TransactionType } from "@prisma/client";
import { injectable } from "tsyringe";

import { ApiError } from "../../../utils/api-error";
import { isMidtransReference } from "./finance-reference-policy";
import { PaginationService } from "../../pagination/pagination.service";
import { PrismaService } from "../../prisma/prisma.service";
import {
  CreateFinanceTransactionDTO,
  UpdateFinanceTransactionDTO,
} from "./dto/finance.dto";

@injectable()
export class FinanceTransactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pagination: PaginationService,
  ) {}

  // === 1. GET ALL TRANSACTIONS (Dengan Filter) ===
  async getAllTransactions(query: {
    page?: number;
    take?: number;
    startDate?: string;
    endDate?: string;
    type?: TransactionType;
    categoryId?: string;
    search?: string;
  }) {
    const where: any = {};

    // Filter Tanggal
    if (query.startDate || query.endDate) {
      where.transactionDate = {};
      if (query.startDate) {
        where.transactionDate.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        const end = new Date(query.endDate);
        end.setDate(end.getDate() + 1); // +1 hari agar inklusif
        where.transactionDate.lt = end;
      }
    }

    // Filter Tipe (INCOME / EXPENSE)
    if (query.type) {
      where.type = query.type;
    }

    // Filter Kategori
    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    // Filter Pencarian (Deskripsi atau Reference Number)
    if (query.search) {
      where.OR = [
        { description: { contains: query.search } },
        { referenceNumber: { contains: query.search } },
      ];
    }

    // Eksekusi Query dengan Pagination
    const count = await this.prisma.financeTransaction.count({ where });

    const transactions = await this.prisma.financeTransaction.findMany({
      where,
      skip: (Number(query.page || 1) - 1) * Number(query.take || 10),
      take: Number(query.take || 10),
      orderBy: { transactionDate: "desc" }, // Urutkan dari yang terbaru
      include: {
        category: { select: { name: true, type: true } },
        user: { select: { name: true } }, // Siapa yang mencatat
        sales: { select: { name: true } }, // Jika terkait komisi sales
        currency: true, //  Tambahan: Tarik info mata uang
      },
    });

    const meta = this.pagination.generateMeta({
      count,
      page: Number(query.page || 1),
      take: Number(query.take || 10),
    });

    return { data: transactions, meta };
  }

  // === 2. GET BY ID ===
  async getTransactionById(id: string) {
    const transaction = await this.prisma.financeTransaction.findUnique({
      where: { id },
      include: {
        category: true,
        user: { select: { name: true, email: true } },
        sales: true,
        currency: true, //  Tambahan: Tarik info mata uang
      },
    });

    if (!transaction) {
      throw new ApiError("Transaksi tidak ditemukan", 404);
    }

    return transaction;
  }

  // === 3. CREATE TRANSACTION ===
  // Perhatikan bahwa kita menerima userId dari Controller (dari token JWT)
  async createTransaction(data: CreateFinanceTransactionDTO, userId: string) {
    if (isMidtransReference(data.referenceNumber)) {
      throw new ApiError("Referensi MIDTRANS dicadangkan untuk pembayaran otomatis", 400);
    }
    // Validasi apakah kategori ada
    const category = await this.prisma.financeCategory.findUnique({
      where: { id: data.categoryId },
    });

    if (!category) {
      throw new ApiError("Kategori keuangan tidak valid", 404);
    }

    // Pastikan tipe transaksi sesuai dengan tipe kategorinya (Mencegah salah input)
    if (category.type !== data.type) {
      throw new ApiError(
        `Tipe transaksi (${data.type}) tidak cocok dengan tipe kategori (${category.type})`,
        400,
      );
    }

    // Siapkan relasi opsional
    const connectRelations: any = {};
    if (data.salesId) {
      connectRelations.sales = { connect: { id: data.salesId } };
    }

    return await this.prisma.financeTransaction.create({
      data: {
        transactionDate: new Date(data.transactionDate),
        type: data.type,
        amount: data.amount,
        description: data.description,
        referenceNumber: data.referenceNumber,
        method: data.method,

        //  Tambahan: Simpan relasi mata uang
        currency: { connect: { code: data.currencyCode } },

        // Relasi Wajib
        category: { connect: { id: data.categoryId } },
        user: { connect: { id: userId } },

        // Relasi Opsional
        ...connectRelations,
      },
      include: {
        category: true,
        currency: true, //  Tambahan: Balikan data mata uang
      },
    });
  }

  // === 4. UPDATE TRANSACTION ===
  async updateTransaction(id: string, data: UpdateFinanceTransactionDTO) {
    const existing = await this.prisma.financeTransaction.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new ApiError("Transaksi tidak ditemukan", 404);
    }

    if (isMidtransReference(existing.referenceNumber)) {
      throw new ApiError("Transaksi Midtrans bersifat read-only", 403);
    }
    if (isMidtransReference(data.referenceNumber)) {
      throw new ApiError("Referensi MIDTRANS dicadangkan untuk pembayaran otomatis", 400);
    }
    if (data.categoryId !== undefined || data.type !== undefined) {
      const category = await this.prisma.financeCategory.findUnique({
        where: { id: data.categoryId || existing.categoryId },
      });
      if (!category) throw new ApiError("Kategori tidak valid", 404);

      const newType = data.type || existing.type;
      if (category.type !== newType) {
        throw new ApiError(
          "Tipe transaksi tidak cocok dengan tipe kategori baru",
          400,
        );
      }
    }

    // Siapkan relasi opsional
    const updateRelations: any = {};

    if (data.categoryId) {
      updateRelations.category = { connect: { id: data.categoryId } };
    }

    //  Tambahan: Update mata uang jika dikirim dari DTO
    if (data.currencyCode) {
      updateRelations.currency = { connect: { code: data.currencyCode } };
    }

    if (data.salesId !== undefined) {
      if (data.salesId) {
        updateRelations.sales = { connect: { id: data.salesId } };
      } else {
        updateRelations.sales = { disconnect: true };
      }
    }

    return await this.prisma.financeTransaction.update({
      where: { id },
      data: {
        transactionDate: data.transactionDate
          ? new Date(data.transactionDate)
          : undefined,
        type: data.type,
        amount: data.amount,
        description: data.description,
        referenceNumber: data.referenceNumber,
        method: data.method,

        ...updateRelations,
      },
      include: {
        category: true,
        currency: true, //  Tambahan: Balikan data mata uang
      },
    });
  }

  // === 5. DELETE TRANSACTION ===
  async deleteTransaction(id: string) {
    const existing = await this.prisma.financeTransaction.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new ApiError("Transaksi tidak ditemukan", 404);
    }

    if (isMidtransReference(existing.referenceNumber)) {
      throw new ApiError("Transaksi Midtrans bersifat read-only", 403);
    }

    return await this.prisma.financeTransaction.delete({
      where: { id },
    });
  }

  async getDebtAndReceivablesSummary() {
    // ... [Kode ini tetap sama] ...
    const unpaidInvoices = await this.prisma.invoice.findMany({
      where: {
        status: { in: ["UNPAID", "OVERDUE"] },
      },
      select: {
        totalAmount: true,
        invoiceNumber: true,
        dueDate: true,
        client: {
          select: {
            b2b: { select: { companyName: true } },
            b2c: { select: { name: true } },
          },
        },
      },
    });

    const totalReceivables = unpaidInvoices.reduce(
      (sum, inv) => sum + Number(inv.totalAmount),
      0,
    );

    const totalVendorCostsAgg = await this.prisma.cashflowCost.aggregate({
      _sum: { total: true },
    });
    const totalVendorBill = Number(totalVendorCostsAgg._sum.total || 0);

    const totalPaidOutAgg = await this.prisma.cashflow.aggregate({
      where: { type: "OUT" },
      _sum: { amount: true },
    });
    const totalPaidOut = Number(totalPaidOutAgg._sum.amount || 0);

    const totalPayables = Math.max(0, totalVendorBill - totalPaidOut);

    return {
      receivables: {
        total: totalReceivables,
        count: unpaidInvoices.length,
        details: unpaidInvoices.map((inv) => ({
          invoiceNumber: inv.invoiceNumber,
          clientName:
            inv.client.b2b?.companyName || inv.client.b2c?.name || "-",
          amount: Number(inv.totalAmount),
          dueDate: inv.dueDate,
        })),
      },
      payables: {
        total: totalPayables,
        estimatedBill: totalVendorBill,
        paidSoFar: totalPaidOut,
      },
    };
  }
}
