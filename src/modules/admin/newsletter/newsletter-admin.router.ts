import { Router } from "express";
import { injectable } from "tsyringe";

import { NextAuthMiddleware } from "../../../middleware/nextAuth.middleware";
import { autoVerifyPermission } from "../../../middleware/permission.middleware";

import { NewsletterAdminController } from "./newsletter-admin.controller";

@injectable()
export class NewsletterAdminRouter {
  private readonly router: Router = Router();

  constructor(
    private readonly newsletterController: NewsletterAdminController,

    private readonly nextAuthMiddleware: NextAuthMiddleware,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    // Seluruh endpoint bersifat internal.
    this.router.use(this.nextAuthMiddleware.verifyNextAuthToken);

    // Data email customer tidak boleh
    // disimpan dalam shared cache.
    this.router.use((_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");

      next();
    });

    this.router.get(
      "/subscribers",

      autoVerifyPermission("newsletter_subscriber", "read"),

      this.newsletterController.getSubscribers,
    );

    this.router.get(
      "/subscribers/export",

      autoVerifyPermission("newsletter_subscriber", "read"),

      this.newsletterController.exportSubscribers,
    );

    this.router.patch(
      "/subscribers/:id/unsubscribe",

      autoVerifyPermission("newsletter_subscriber", "read"),

      autoVerifyPermission("newsletter_subscriber", "update"),

      this.newsletterController.unsubscribe,
    );
  }

  getRouter(): Router {
    return this.router;
  }
}
