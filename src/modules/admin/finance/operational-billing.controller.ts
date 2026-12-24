import { NextFunction, Request, Response } from "express";
import { injectable } from "tsyringe";
import { AuthenticatedRequest } from "../../../middleware/AuthenticatedUser";
import { ApiError } from "../../../utils/api-error";
import { OperationalBillingService } from "./operational-billing.service";

function actor(req: Request) {
  const user = (req as AuthenticatedRequest).user;
  if (!user?.id) throw new ApiError("Unauthorized", 401);
  return user.id;
}
function billId(req: Request) {
  const id = req.params.id;
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw new ApiError("Invalid bill ID", 400);
  return id;
}

@injectable()
export class OperationalBillingController {
  constructor(private readonly service: OperationalBillingService) {}

  list = async (req: Request, res: Response, next: NextFunction) => {
    try { actor(req); res.set("Cache-Control", "no-store").json(await this.service.list(req.query)); }
    catch (e) { next(e); }
  };
  history = async (req: Request, res: Response, next: NextFunction) => {
    try { actor(req); res.set("Cache-Control", "no-store").json(await this.service.history(billId(req), req.query)); }
    catch (e) { next(e); }
  };
  create = async (req: Request, res: Response, next: NextFunction) => {
    try { res.status(201).json({ data: await this.service.create(req.body, actor(req)) }); }
    catch (e) { next(e); }
  };
  update = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ data: await this.service.update(billId(req), req.body, actor(req)) }); }
    catch (e) { next(e); }
  };
}
