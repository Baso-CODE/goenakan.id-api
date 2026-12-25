import type { Request, Response, NextFunction } from "express";
import { injectable } from "tsyringe";
import { PrismaService } from "../../prisma/prisma.service";
import { listPotentialProducts } from "./potential-product.helper";

@injectable()
export class PotentialProductController {
  constructor(private readonly prisma: PrismaService) {}

  list = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json(await listPotentialProducts(this.prisma, { search: req.query.search, page: req.query.page })); }
    catch (error) { next(error); }
  };

  categories = async (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await this.prisma.productCategory.findMany({
        where: { isActive: true }, select: { id: true, name_id: true },
        orderBy: [{ name_id: "asc" }, { id: "asc" }],
      }));
    } catch (error) { next(error); }
  };
}
