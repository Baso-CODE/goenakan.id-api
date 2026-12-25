import { Router, urlencoded } from "express";
import { PrismaService } from "../prisma/prisma.service";
import { createNewsletterAnalyticsRouter } from "./analytics.router";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { injectable } from "tsyringe";
import { NewsletterService } from "../web-clients/newsletter/newsletter.service";
@injectable()
export class NewsletterOneClickRouter {
  private readonly router = Router();
  constructor(service: NewsletterService, prisma: PrismaService) {
    this.router.use(createNewsletterAnalyticsRouter(prisma));
    const limiter = rateLimit({
      windowMs: 15 * 60_000,
      limit: 120,
      standardHeaders: "draft-8",
      legacyHeaders: false,
    });
    const multipart = multer({
      limits: { ...{ fieldArrayIndexLimit: 1 }, fields: 1, fieldSize: 128, files: 0, parts: 2 },
    }).none();
    this.router.post(
      "/unsubscribe-one-click",
      limiter,
      urlencoded({ extended: false, limit: "1kb" }),
      (req, res, next) => {
        if (req.is("multipart/form-data")) multipart(req, res, next);
        else next();
      },
      async (req, res, next) => {
        res.setHeader("Cache-Control", "no-store");
        try {
          const token = req.query.token;
          if (
            typeof token !== "string" ||
            !/^[a-f0-9]{64}$/.test(token) ||
            req.body?.["List-Unsubscribe"] !== "One-Click"
          ) {
            res.status(400).send("Invalid unsubscribe request.");
            return;
          }
          await service.unsubscribe(token, req.query.r);
          res.status(200).send("Unsubscribe request processed.");
        } catch (error) {
          next(error);
        }
      },
    );
  }
  getRouter(): Router {
    return this.router;
  }
}
