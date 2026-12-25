import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { autoInjectable } from "tsyringe";
import { NextAuthMiddleware } from "../../../middleware/nextAuth.middleware";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";
import { verifySuperAdmin } from "../../../middleware/superAdmin.middleware";
import { ApiError } from "../../../utils/api-error";
import { MediaLibraryService } from "./media-library.service";

const upload = multer({ storage: multer.memoryStorage(), limits: {
  ...{ fieldArrayIndexLimit: 1 }, fileSize: 10 * 1024 * 1024, files: 1, fields: 0, parts: 2,
} }).single("image");

@autoInjectable()
export class MediaLibraryRouter {
  private readonly router = Router();

  constructor(private readonly service: MediaLibraryService, auth: NextAuthMiddleware) {
    this.router.use(auth.verifyNextAuthToken);
    this.router.use(autoVerifyPermission("media_asset", "read"));
    this.router.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
    this.router.get("/", this.list);
    this.router.get("/classified", verifySuperAdmin, this.classified);
    this.router.get("/import/preview", verifySuperAdmin, this.importPreview);
    this.router.post("/import/selected", verifySuperAdmin, autoVerifyPermission("media_asset", "create"), this.importSelected);
    this.router.get("/:id/usage", verifySuperAdmin, this.usage);
    this.router.post("/", autoVerifyPermission("media_asset", "create"), (req, res, next) => {
      upload(req, res, (error) => {
        if (error instanceof multer.MulterError) {
          next(new ApiError(error.code === "LIMIT_FILE_SIZE" ? "Maximum image size is 10 MB" : "Invalid image upload", error.code === "LIMIT_FILE_SIZE" ? 413 : 400));
        } else if (error) next(new ApiError("Invalid image upload", 400));
        else next();
      });
    }, this.create);
    this.router.patch("/:id", autoVerifyPermission("media_asset", "update"), this.update);
    // No DELETE endpoint. Archiving does not remove the Cloudinary object.
  }

  private importPreview = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as Request & { user?: { id?: string } }).user;
      if (!user?.id) throw new ApiError("Unauthorized", 401);
      res.json(await this.service.importPreview(req.query, user.id));
    }
    catch (error) { next(error); }
  };

  private importSelected = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as Request & { user?: { id?: string } }).user;
      if (!user?.id) throw new ApiError("Unauthorized", 401);
      res.json(await this.service.importSelected(req.body, user.id));
    } catch (error) { next(error); }
  };

  private classified = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json(await this.service.classified(req.query)); }
    catch (error) { next(error); }
  };

  private usage = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ data: await this.service.usage(String(req.params.id)) }); }
    catch (error) { next(error); }
  };
  private list = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json(await this.service.list({ page: req.query.page, limit: req.query.limit, q: req.query.q, status: req.query.status, format: req.query.format, sort: req.query.sort, origin: req.query.origin, dateFrom: req.query.dateFrom, dateTo: req.query.dateTo })); } catch (error) { next(error); }
  };
  private create = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as Request & { user?: { id?: string } }).user;
      if (!user?.id) throw new ApiError("Unauthorized", 401);
      const { asset, reused } = await this.service.upload(req.file, user.id);
      res.status(reused ? 200 : 201).json({ data: asset, reused });
    } catch (error) { next(error); }
  };
  private update = async (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ data: await this.service.update(String(req.params.id), req.body) }); }
    catch (error) { next(error); }
  };
  getRouter(): Router { return this.router; }
}
