import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { rateLimit } from "express-rate-limit";
import { injectable } from "tsyringe";
import type { AuthenticatedRequest } from "../../../middleware/AuthenticatedUser";
import { NextAuthMiddleware } from "../../../middleware/nextAuth.middleware";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";
import { ApiError } from "../../../utils/api-error";
import { parseSchedule } from "../../newsletter-delivery/delivery-policy";
import { parseVersion } from "../newsletter-campaign/campaign-validation";
import { NewsletterDeliveryService } from "./newsletter-delivery.service";
const handle =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
const testLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
function id(req: Request) {
  const value = req.params.id;
  if (typeof value !== "string" || !value || value.length > 100)
    throw new ApiError("Invalid campaign ID.", 400);
  return value;
}
function user(req: Request) {
  const value = (req as AuthenticatedRequest).user;
  if (!value?.id) throw new ApiError("Unauthorized.", 401);
  return value;
}
function body(req: Request, keys: string[]) {
  const value = req.body;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new ApiError("Invalid request.", 400);
  return value;
}
@injectable()
export class NewsletterDeliveryRouter {
  private readonly router = Router();
  constructor(service: NewsletterDeliveryService, auth: NextAuthMiddleware) {
    const read = autoVerifyPermission("newsletter_campaign", "read");
    const viewDelivery = autoVerifyPermission("newsletter_delivery", "read");
    const createDelivery = autoVerifyPermission(
      "newsletter_delivery",
      "create",
    );
    const updateDelivery = autoVerifyPermission(
      "newsletter_delivery",
      "update",
    );
    // Route-specific auth: no global middleware on unrelated newsletter routes.
    this.router.get(
      "/analytics/overview",
      auth.verifyNextAuthToken,
      read,
      viewDelivery,
      handle(async (req, res) => {
        res.setHeader("Cache-Control", "private, no-store");
        res.json({
          data: await service.analyticsOverview(
            req.query.from,
            req.query.to,
            req.query.locale,
          ),
        });
      }),
    );
    this.router.get(
      "/campaigns/:id/delivery",
      auth.verifyNextAuthToken,
      read,
      viewDelivery,
      handle(async (req, res) => {
        res.setHeader("Cache-Control", "private, no-store");
        res.json({ data: await service.summary(id(req)) });
      }),
    );
    this.router.post(
      "/campaigns/:id/test-email",
      auth.verifyNextAuthToken,
      read,
      viewDelivery,
      createDelivery,
      testLimiter,
      handle(async (req, res) => {
        const input = body(req, ["version"]);
        res.json({
          data: await service.testEmail(
            id(req),
            parseVersion(input),
            user(req).email,
          ),
        });
      }),
    );
    this.router.post(
      "/campaigns/:id/queue",
      auth.verifyNextAuthToken,
      read,
      viewDelivery,
      createDelivery,
      handle(async (req, res) => {
        const input = body(req, ["version", "scheduledAt"]);
        res
          .status(202)
          .json({
            data: await service.queue(
              id(req),
              parseVersion(input),
              parseSchedule(input.scheduledAt),
              user(req).id,
            ),
          });
      }),
    );
    this.router.post(
      "/campaigns/:id/cancel",
      auth.verifyNextAuthToken,
      read,
      viewDelivery,
      updateDelivery,
      handle(async (req, res) => {
        body(req, []);
        res.json({ data: await service.cancel(id(req), user(req).id) });
      }),
    );
  }
  getRouter(): Router {
    return this.router;
  }
}
