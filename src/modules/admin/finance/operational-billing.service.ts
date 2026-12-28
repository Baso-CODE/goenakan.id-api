import { OperationalBill, Prisma } from "@prisma/client";
import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { PrismaService } from "../../prisma/prisma.service";
import {
  billState,
  nextStatus,
  parseBill,
  parseHistory,
  parseList,
  parseUpdate,
  validCurrency,
  wibWindow,
} from "./operational-billing.helper";

const TAKE = 20;
function serialize(row: OperationalBill, window = wibWindow()) {
  return {
    ...row,
    amount: row.amount.toFixed(2),
    dueDate: row.dueDate.toISOString().slice(0, 10),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    displayStatus: billState(
      row.status,
      row.dueDate,
      window.today,
      window.through,
    ),
  };
}
function conflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002")
      throw new ApiError(
        "Invoice reference already exists for this provider",
        409,
      );
    if (error.code === "P2034")
      throw new ApiError("Concurrent update. Refresh and retry.", 409);
    if (error.code === "P2003")
      throw new ApiError(
        "Referenced currency changed. Refresh and retry.",
        409,
      );
  }
  throw error;
}

@injectable()
export class OperationalBillingService {
  constructor(private readonly prisma: PrismaService) {}

  async list(raw: unknown, now = new Date()) {
    const q = parseList(raw);
    const window = wibWindow(now);
    const unpaid: Prisma.OperationalBillWhereInput = { status: "UNPAID" };
    const overdue: Prisma.OperationalBillWhereInput = {
      ...unpaid,
      dueDate: { lt: window.today },
    };
    const upcoming: Prisma.OperationalBillWhereInput = {
      ...unpaid,
      dueDate: { gte: window.today, lte: window.through },
    };
    const base: Prisma.OperationalBillWhereInput =
      q.status === "OPEN"
        ? unpaid
        : q.status === "OVERDUE"
          ? overdue
          : q.status === "DUE_SOON"
            ? upcoming
            : q.status === "ALL"
              ? {}
              : { status: q.status };
    const where: Prisma.OperationalBillWhereInput = q.search
      ? {
          ...base,
          OR: [
            { provider: { contains: q.search } },
            { name: { contains: q.search } },
            { reference: { contains: q.search } },
          ],
        }
      : base;

    // A single consistent, read-only snapshot; summary always covers ALL confirmed unpaid bills.
    const groupByCurrency = (filter: Prisma.OperationalBillWhereInput) =>
      this.prisma.operationalBill.groupBy({
        by: ["currencyCode"],
        where: filter,
        orderBy: { currencyCode: "asc" },
        _sum: { amount: true },
        _count: { _all: true },
      });

    // A single consistent, read-only snapshot; summary always covers ALL confirmed unpaid bills.
    const [rows, total, master, all, late, soon] =
      await this.prisma.$transaction(
        [
          this.prisma.operationalBill.findMany({
            where,
            orderBy: [{ dueDate: "asc" }, { id: "asc" }],
            skip: (q.page - 1) * TAKE,
            take: TAKE,
          }),
          this.prisma.operationalBill.count({ where }),
          this.prisma.currency.findMany({
            select: { code: true, name: true },
            orderBy: { code: "asc" },
          }),
          groupByCurrency(unpaid),
          groupByCurrency(overdue),
          groupByCurrency(upcoming),
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );

    type CurrencyGroup = Awaited<ReturnType<typeof groupByCurrency>>[number];

    const bucket = (r: CurrencyGroup | undefined) => ({
      amount: r?._sum?.amount?.toFixed(2) ?? "0.00",
      count: r?._count?._all ?? 0,
    });
    return {
      asOf: window.today.toISOString().slice(0, 10),
      through: window.through.toISOString().slice(0, 10),
      data: rows.map((r) => serialize(r, window)),
      currencies: master.filter((c) => validCurrency(c.code)),
      summary: all
        .map((r) => ({
          currencyCode: r.currencyCode,
          outstanding: bucket(r),
          overdue: bucket(late.find((x) => x.currencyCode === r.currencyCode)),
          dueSoon: bucket(soon.find((x) => x.currencyCode === r.currencyCode)),
        }))
        .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
      meta: { page: q.page, perPage: TAKE, total },
    };
  }

  async create(raw: unknown, actorId: string) {
    const data = parseBill(raw);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const currency = await tx.currency.findUnique({
          where: { code: data.currencyCode },
          select: { code: true },
        });
        if (currency?.code !== data.currencyCode)
          throw new ApiError("Currency is not registered", 400);
        const row = await tx.operationalBill.create({
          data: {
            ...data,
            status: "UNPAID",
            createdBy: actorId,
            updatedBy: actorId,
          },
        });
        const snapshot = serialize(row);
        await tx.operationalBillEvent.create({
          data: { billId: row.id, action: "CREATE", actorId, snapshot },
        });
        return snapshot;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async update(id: string, raw: unknown, actorId: string) {
    const command = parseUpdate(raw);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.operationalBill.findUnique({ where: { id } });
        if (!existing) throw new ApiError("Bill not found", 404);
        if (existing.version !== command.version)
          throw new ApiError("Bill has changed. Refresh first.", 409);
        const status = nextStatus(existing.status, command.action);
        const bill = command.action === "EDIT" ? command.bill : undefined;
        if (bill) {
          const currency = await tx.currency.findUnique({
            where: { code: bill.currencyCode },
            select: { code: true },
          });
          if (currency?.code !== bill.currencyCode)
            throw new ApiError("Currency is not registered", 400);
        }
        const result = await tx.operationalBill.updateMany({
          where: { id, version: command.version, status: existing.status },
          data: {
            ...bill,
            status,
            updatedBy: actorId,
            version: { increment: 1 },
          },
        });
        if (result.count !== 1)
          throw new ApiError("Bill has changed. Refresh first.", 409);
        const row = await tx.operationalBill.findUniqueOrThrow({
          where: { id },
        });
        const snapshot = serialize(row);
        await tx.operationalBillEvent.create({
          data: { billId: row.id, action: command.action, actorId, snapshot },
        });
        return snapshot;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async history(id: string, raw: unknown) {
    const page = parseHistory(raw);
    const where = { billId: id };
    const [bill, rows, total] = await this.prisma.$transaction(
      [
        this.prisma.operationalBill.findUnique({
          where: { id },
          select: { id: true },
        }),
        this.prisma.operationalBillEvent.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (page - 1) * TAKE,
          take: TAKE,
        }),
        this.prisma.operationalBillEvent.count({ where }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    if (!bill) throw new ApiError("Bill not found", 404);
    return { data: rows, meta: { page, perPage: TAKE, total } };
  }
}
