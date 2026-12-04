import type { NextFunction, Request, Response } from "express";

import type { NewsletterSubscriberStatus } from "@prisma/client";

import { injectable } from "tsyringe";
import { ApiError } from "../../../utils/api-error";
import { NewsletterAdminService } from "./newsletter-admin.service";

const VALID_STATUSES = [
  "PENDING",
  "SUBSCRIBED",
  "UNSUBSCRIBED",
  "BOUNCED",
] as const;

function parseInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new ApiError("Invalid pagination parameter.", 400);
  }

  const result = Number(value);

  if (!Number.isSafeInteger(result) || result < min || result > max) {
    throw new ApiError("Invalid pagination parameter.", 400);
  }

  return result;
}

function parseLocale(value: unknown): "id" | "en" | undefined {
  if (value === undefined || value === "all") {
    return undefined;
  }

  if (value === "id" || value === "en") {
    return value;
  }

  throw new ApiError("Invalid locale.", 400);
}

@injectable()
export class NewsletterAdminController {
  constructor(private readonly newsletterService: NewsletterAdminService) {}

  // ==========================================
  // GET SUBSCRIBERS
  // ==========================================
  getSubscribers = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = parseInteger(req.query.page, 1, 1, 100_000);

      const take = parseInteger(req.query.take, 20, 1, 100);

      const rawSearch = req.query.search;

      if (
        rawSearch !== undefined &&
        (typeof rawSearch !== "string" || rawSearch.length > 254)
      ) {
        throw new ApiError("Invalid search parameter.", 400);
      }

      const search =
        typeof rawSearch === "string" ? rawSearch.trim() : undefined;

      let status: NewsletterSubscriberStatus | undefined;

      if (req.query.status !== undefined && req.query.status !== "all") {
        const rawStatus = req.query.status;

        if (
          typeof rawStatus !== "string" ||
          !VALID_STATUSES.some((item) => item === rawStatus)
        ) {
          throw new ApiError("Invalid subscriber status.", 400);
        }

        status = rawStatus as NewsletterSubscriberStatus;
      }

      const locale = parseLocale(req.query.locale);

      const result = await this.newsletterService.getSubscribers({
        page,
        take,
        search,
        status,
        locale,
      });

      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  // ==========================================
  // UNSUBSCRIBE
  // ==========================================
  unsubscribe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id;

      if (typeof id !== "string" || !id.trim() || id.length > 100) {
        throw new ApiError("Invalid subscriber ID.", 400);
      }

      const subscriber = await this.newsletterService.unsubscribeSubscriber(id);

      res.status(200).json({
        success: true,
        data: subscriber,
      });
    } catch (error) {
      next(error);
    }
  };

  // ==========================================
  // EXPORT CSV
  // ==========================================
  exportSubscribers = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const locale = parseLocale(req.query.locale);

      const csv = await this.newsletterService.exportActiveSubscribers(locale);

      const date = new Date().toISOString().slice(0, 10);

      res.setHeader("Content-Type", "text/csv; charset=utf-8");

      res.setHeader(
        "Content-Disposition",
        `attachment; filename="newsletter-subscribers-${date}.csv"`,
      );

      res.status(200).send(csv);
    } catch (error) {
      next(error);
    }
  };
}
