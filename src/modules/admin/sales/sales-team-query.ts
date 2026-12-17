import type { Prisma } from "@prisma/client";
import { ApiError } from "../../../utils/api-error";

export function salesTeamQuery(query: Record<string, unknown>) {
  const integer = (value: unknown, fallback: number, max: number) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value)) throw new ApiError("Invalid pagination", 400);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new ApiError("Invalid pagination", 400);
    return n;
  };
  const page = integer(query.page, 1, 10000);
  const take = integer(query.take, 20, 100);
  if (query.search !== undefined && (typeof query.search !== "string" || query.search.length > 100)) throw new ApiError("Invalid search", 400);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const where: Prisma.UserWhereInput = {
    role: { name: "ADMIN_SALES" },
    ...(search ? { OR: [{ name: { contains: search } }, { email: { contains: search } }, { phone: { contains: search } }] } : {}),
  };
  return { page, take, where };
}
