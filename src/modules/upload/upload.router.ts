import { Router } from "express";
import { autoInjectable } from "tsyringe";
import { NextAuthMiddleware } from "../../middleware/nextAuth.middleware";
import { autoVerifyAnyPermission } from "../../middleware/permission.middleware";
import { strictLimiter } from "../../middleware/rateLimiter.middleware";
import { UploadController } from "./upload.controller";

@autoInjectable()
export class UploadRouter {
  private readonly router: Router = Router();

  constructor(
    private readonly controller: UploadController,
    private readonly nextAuthMiddleware: NextAuthMiddleware,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes = (): void => {
    // 🛡️ Pasang middleware agar hanya user terotentikasi yang bisa akses
    this.router.use(this.nextAuthMiddleware.verifyNextAuthToken);

    // 🌐 Endpoint: GET /api/upload/signature?folder=namanya
    this.router.get("/signature", strictLimiter, autoVerifyAnyPermission(["create_success_story", "update_success_story"]), this.controller.getSignature);
    // Product V1/V2 and Supplier COGS. Purpose-specific permissions checked
    // against the authenticated staff identity before issuance.
    this.router.post("/direct-signature", strictLimiter, this.controller.getDirectUploadSignature);

  };

  getRouter(): Router {
    return this.router;
  }
}
