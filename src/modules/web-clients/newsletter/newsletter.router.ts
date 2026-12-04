import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { injectable } from "tsyringe";

import { NewsletterController } from "./newsletter.controller";

const newsletterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,

  message: {
    success: false,
    message: "Too many subscription requests.",
  },
});

const tokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,

  message: {
    success: false,
    message: "Too many requests.",
  },
});

@injectable()
export class NewsletterRouter {
  private readonly router: Router = Router();

  constructor(private readonly newsletterController: NewsletterController) {
    this.router.use((_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");

      next();
    });

    this.router.post(
      "/subscribe",
      newsletterLimiter,
      this.newsletterController.subscribe,
    );

    this.router.post(
      "/confirm",
      tokenLimiter,
      this.newsletterController.confirm,
    );

    this.router.post(
      "/unsubscribe",
      tokenLimiter,
      this.newsletterController.unsubscribe,
    );
  }

  getRouter(): Router {
    return this.router;
  }
}
