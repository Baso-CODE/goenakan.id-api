import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { injectable } from "tsyringe";
import type { AuthenticatedRequest } from "../../../middleware/AuthenticatedUser";
import { NextAuthMiddleware } from "../../../middleware/nextAuth.middleware";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";
import { requireMediaReadWhenSelected } from "../media-library/media-selection";
import { ApiError } from "../../../utils/api-error";
import {
  parseContent,
  parseListQuery,
  parseLocale,
  parseVersion,
  type ContentKind,
} from "./campaign-validation";
import { NewsletterCampaignService } from "./newsletter-campaign.service";

// Express 4: forward asynchronous errors explicitly.
const handle =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };

function actor(req: Request): string {
  const id = (req as AuthenticatedRequest).user?.id;
  if (!id) throw new ApiError("Unauthorized.", 401);
  return id;
}
function recordId(req: Request): string {
  const id = req.params.id;
  if (typeof id !== "string" || !id.trim() || id.length > 100)
    throw new ApiError("Invalid ID.", 400);
  return id;
}

@injectable()
export class NewsletterCampaignRouter {
  private readonly router = Router();
  constructor(
    private readonly service: NewsletterCampaignService,
    auth: NextAuthMiddleware,
  ) {
    this.router.use(auth.verifyNextAuthToken);
    this.router.use((_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");
      next();
    });
    this.router.get(
      "/campaigns/audience",
      autoVerifyPermission("newsletter_campaign", "read"),
      handle(async (req, res) => {
        res.json({
          data: await this.service.estimateAudience(
            parseLocale(req.query.locale),
          ),
        });
      }),
    );
    this.register("campaign", "/campaigns", "newsletter_campaign");
    this.register("template", "/templates", "newsletter_template");
  }
  private register(
    kind: ContentKind,
    path: string,
    module: "newsletter_campaign" | "newsletter_template",
  ) {
    const read = autoVerifyPermission(module, "read");
    this.router.get(
      path,
      read,
      handle(async (req, res) => {
        res.json(await this.service.list(kind, parseListQuery(req.query)));
      }),
    );
    this.router.post(
      path,
      read,
      autoVerifyPermission(module, "create"),
      requireMediaReadWhenSelected("imageMediaAssetId"),
      handle(async (req, res) => {
        const data = await this.service.create(
          kind,
          parseContent(req.body),
          actor(req),
        );
        res.status(201).json({ success: true, data });
      }),
    );
    this.router.patch(
      `${path}/:id`,
      read,
      autoVerifyPermission(module, "update"),
      requireMediaReadWhenSelected("imageMediaAssetId"),
      handle(async (req, res) => {
        const data = await this.service.update(
          kind,
          recordId(req),
          parseVersion(req.body),
          parseContent(req.body, true),
          actor(req),
        );
        res.json({ success: true, data });
      }),
    );
    this.router.delete(
      `${path}/:id`,
      read,
      autoVerifyPermission(module, "delete"),
      handle(async (req, res) => {
        await this.service.remove(kind, recordId(req), parseVersion(req.body));
        res.json({ success: true });
      }),
    );
  }
  getRouter(): Router {
    return this.router;
  }
}
