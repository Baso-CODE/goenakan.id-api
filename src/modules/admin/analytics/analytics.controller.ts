import { AuthenticatedRequest } from "../../../middleware/AuthenticatedUser";
import { ApiError } from "../../../utils/api-error";
// src/modules/analytics/analytics.controller.ts

import { NextFunction, Request, Response } from "express";
import { injectable } from "tsyringe";
import { AnalyticsFilterQuery, isDateOnly, isValidCalendarDate } from "./analytics.helper";
import { MarketingAnalyticsQuery } from "./marketing-analytics.service";
import { AnalyticsService } from "./analytics.service";
import { parseCustomerSegment } from "./customer-metrics.helper";
import { parseQuotationListQuery } from "./quotation-metrics.helper";
import { parseOperationOrdersQuery } from "./operations-drilldown.helper";

// =========================================================================
// CONSTANTS
// =========================================================================

const VALID_RANGES = [
  "this_month",
  "last_month",
  "today",
  "7days",
  "14days",
  "30days",
  "90days",
  "1year",
  "custom",
] as const;

type ValidRange = (typeof VALID_RANGES)[number];

const DEFAULT_RANGE: ValidRange = "30days";

// =========================================================================
// CUSTOM ERROR
// =========================================================================
class ValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

// =========================================================================
// CONTROLLER
// =========================================================================

@injectable()
export class AnalyticsController {
  constructor(private analyticsService: AnalyticsService) {}

  // =======================================================================
  // TAB 2: Sales Overview
  // =======================================================================
  getSalesOverview = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const queryParams = this.parseFilterQuery(req, DEFAULT_RANGE);

      const data =
        await this.analyticsService.getSalesOverviewData(queryParams);

      res.status(200).json({
        success: true,
        data,
        meta: {
          range: queryParams.range,
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // =======================================================================
  // TAB 3: Customer Analytics
  // =======================================================================
  getCustomerAnalytics = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const queryParams = this.parseFilterQuery(req, DEFAULT_RANGE);
      const rawCustomerType = req.query.customerType;
      if (rawCustomerType !== undefined &&
          (typeof rawCustomerType !== "string" || !["all", "B2B", "B2C"].includes(rawCustomerType))) {
        throw new ValidationError("Invalid customerType. Allowed: all, B2B, B2C.");
      }
      const customerType = parseCustomerSegment(rawCustomerType);

      const data = await this.analyticsService.getCustomerAnalyticsData({ ...queryParams, customerType });

      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({
        success: true,
        data,
        meta: {
          range: queryParams.range,
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // =======================================================================
  // TAB 4: Ops Analytics (BARU - sebelumnya belum di-expose)
  // =======================================================================
  getOpsAnalytics = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const queryParams = this.parseFilterQuery(req, DEFAULT_RANGE);

      const data = await this.analyticsService.getOpsAnalyticsData(queryParams);

      res.status(200).json({
        success: true,
        data,
        meta: {
          range: queryParams.range,
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // Read-only Sales Order drill-down, protected by analytics + order read permissions.
  getOperationOrders = async (req: Request, res: Response, next: NextFunction) => {
    try {
      let query: ReturnType<typeof parseOperationOrdersQuery>;
      try {
        query = parseOperationOrdersQuery(req.query);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : "Invalid operations query");
      }
      const data = await this.analyticsService.getOperationOrders(query);
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  // ==========================================
  // TAB 5: QUOTATION ANALYTICS
  // ==========================================
  getQuotationAnalytics = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const queryParams = this.parseFilterQuery(req, DEFAULT_RANGE);

      const data =
        await this.analyticsService.getQuotationAnalyticsData(queryParams);

      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({
        success: true,

        data,

        meta: {
          range: queryParams.range,

          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // Read-only quotation drill-down; analytics and quotation read permissions required.
  getQuotationList = async (req: Request, res: Response, next: NextFunction) => {
    try {
      let query: ReturnType<typeof parseQuotationListQuery>;
      try {
        query = parseQuotationListQuery(req.query);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : "Invalid quotation list query");
      }
      const data = await this.analyticsService.getQuotationList(query);
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  // =======================================================================
  // PRIVATE HELPERS
  // =======================================================================

  /**
   * Parse & validasi query parameters dari request.
   * Throw ValidationError kalau parameter tidak valid.
   */
  // SALES PERFORMANCE: role-specific endpoints, no broad read_analytics grant.
  getSalesPerformance = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const actor = (req as AuthenticatedRequest).user;
      if (!actor) throw new ApiError("Unauthorized", 401);
      const query = this.parseFilterQuery(req, DEFAULT_RANGE);
      if (
        req.query.salesUserId !== undefined &&
        (typeof req.query.salesUserId !== "string" ||
          !req.query.salesUserId.trim())
      )
        throw new ApiError("Invalid salesUserId", 400);
      if (
        req.query.currency !== undefined &&
        typeof req.query.currency !== "string"
      )
        throw new ApiError("Invalid currency", 400);
      const data = await this.analyticsService.salesPerformance.getPerformance(
        query,
        actor.id,
        false,
        req.query.salesUserId as string | undefined,
        req.query.currency as string | undefined,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getMySalesPerformance = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const actor = (req as AuthenticatedRequest).user;
      if (!actor) throw new ApiError("Unauthorized", 401);
      if (req.query.salesUserId !== undefined || req.query.userId !== undefined)
        throw new ApiError(
          "Personal analytics cannot select another user",
          403,
        );
      if (
        req.query.currency !== undefined &&
        typeof req.query.currency !== "string"
      )
        throw new ApiError("Invalid currency", 400);
      const query = this.parseFilterQuery(req, DEFAULT_RANGE);
      const data = await this.analyticsService.salesPerformance.getPerformance(
        query,
        actor.id,
        true,
        undefined,
        req.query.currency as string | undefined,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getSalesOwnership = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const actor = (req as AuthenticatedRequest).user;
      if (!actor) throw new ApiError("Unauthorized", 401);
      const data = await this.analyticsService.salesPerformance.getOwnership(
        actor.id,
        req.query.documentType,
        req.query.documentId,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  changeSalesOwnership = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const actor = (req as AuthenticatedRequest).user;
      if (!actor) throw new ApiError("Unauthorized", 401);
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
        throw new ApiError("Invalid payload", 400);
      const data = await this.analyticsService.salesPerformance.changeOwnership(
        actor.id,
        req.body,
      );
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  // ==========================================
  // TAB: SAMPLE ANALYTICS
  // ==========================================
  getSampleAnalytics = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const actor = (req as AuthenticatedRequest).user;

      if (!actor) {
        throw new ApiError("Unauthorized", 401);
      }

      const { currency, salesUserId, page, limit } = req.query;

      // ======================================
      // VALIDATE CURRENCY
      // ======================================
      if (
        currency !== undefined &&
        (typeof currency !== "string" || !/^[A-Z]{3}$/i.test(currency.trim()))
      ) {
        throw new ApiError("Invalid currency", 400);
      }

      // ======================================
      // VALIDATE SALES USER
      // ======================================
      if (
        salesUserId !== undefined &&
        (typeof salesUserId !== "string" || !salesUserId.trim())
      ) {
        throw new ApiError("Invalid salesUserId", 400);
      }

      // ======================================
      // VALIDATE PAGINATION
      // ======================================
      if (
        page !== undefined &&
        (typeof page !== "string" || !/^[1-9]\d*$/.test(page))
      ) {
        throw new ApiError("Invalid page", 400);
      }

      if (
        limit !== undefined &&
        (typeof limit !== "string" || !/^[1-9]\d*$/.test(limit))
      ) {
        throw new ApiError("Invalid limit", 400);
      }

      // ======================================
      // DATE FILTER
      // ======================================
      const queryParams = this.parseFilterQuery(req, DEFAULT_RANGE);

      // ======================================
      // GET SAMPLE ANALYTICS
      // ======================================
      const data = await this.analyticsService.getSampleAnalyticsData({
        ...queryParams,

        currency:
          typeof currency === "string"
            ? currency.trim().toUpperCase()
            : undefined,

        salesUserId:
          typeof salesUserId === "string" ? salesUserId.trim() : undefined,

        page: typeof page === "string" ? Number(page) : 1,

        limit: typeof limit === "string" ? Number(limit) : 20,
      });

      res.setHeader("Cache-Control", "private, no-store");

      res.status(200).json({
        success: true,

        data,

        meta: {
          range: queryParams.range,
          generatedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  getMarketingAnalytics = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const base = this.parseFilterQuery(req, "this_month");
      const query: MarketingAnalyticsQuery = {
        ...base,
        compare: req.query.compare === "true",
        activity: req.query.activity ? String(req.query.activity) : undefined,
        channelGroup: req.query.channelGroup ? String(req.query.channelGroup) : undefined,
        platform: req.query.platform ? String(req.query.platform) : undefined,
        campaign: req.query.campaign ? String(req.query.campaign) : undefined,
        temperature: req.query.temperature ? String(req.query.temperature) : undefined,
        country: req.query.country ? String(req.query.country) : undefined,
      };
      const data = await this.analyticsService.getMarketingAnalyticsData(query);
      res.status(200).json({
        success: true,
        data,
        meta: { range: query.range, generatedAt: new Date().toISOString() },
      });
    } catch (error) {
      next(error);
    }
  };

  private parseFilterQuery(
    req: Request,
    defaultRange: ValidRange,
  ): AnalyticsFilterQuery {
    const { range, startDate, endDate } = req.query;

    // 1. Validasi range
    const rangeStr = range ? String(range).toLowerCase() : defaultRange;

    if (!this.isValidRange(rangeStr)) {
      throw new ValidationError(
        `Invalid range parameter. Allowed: ${VALID_RANGES.join(", ")}`,
      );
    }

    // 2. Validasi custom range
    let parsedStartDate: string | undefined;
    let parsedEndDate: string | undefined;

    if (rangeStr === "custom") {
      if (!startDate || !endDate) {
        throw new ValidationError(
          "startDate and endDate are required when range=custom",
        );
      }

      if (typeof startDate !== "string" || typeof endDate !== "string") {
        throw new ValidationError("startDate and endDate must be single date strings");
      }
      const startStr = startDate;
      const endStr = endDate;
      if ((isDateOnly(startStr) && !isValidCalendarDate(startStr)) ||
          (isDateOnly(endStr) && !isValidCalendarDate(endStr))) {
        throw new ValidationError("Invalid calendar date");
      }

      // Validasi format date
      const startObj = new Date(startStr);
      const endObj = new Date(endStr);

      if (isNaN(startObj.getTime())) {
        throw new ValidationError(
          "Invalid startDate format. Use ISO 8601 (e.g. 2026-01-01 or 2026-01-01T00:00:00Z)",
        );
      }

      if (isNaN(endObj.getTime())) {
        throw new ValidationError(
          "Invalid endDate format. Use ISO 8601 (e.g. 2026-01-31 or 2026-01-31T23:59:59Z)",
        );
      }

      // Validasi start <= end
      if (startObj > endObj) {
        throw new ValidationError(
          "startDate must be before or equal to endDate",
        );
      }

      // Validasi range maksimal 1 tahun (proteksi performa)
      const maxRangeDays = 366;
      const diffDays =
        (endObj.getTime() - startObj.getTime()) / (1000 * 60 * 60 * 24);
      const isCalendarRange = isDateOnly(startStr) && isDateOnly(endStr);
      if (diffDays + (isCalendarRange ? 1 : 0) > maxRangeDays) {
        throw new ValidationError(
          `Custom range cannot exceed ${maxRangeDays} days`,
        );
      }

      parsedStartDate = startStr;
      parsedEndDate = endStr;
    }

    return {
      range: rangeStr,
      startDate: parsedStartDate,
      endDate: parsedEndDate,
    };
  }

  private isValidRange(range: string): range is ValidRange {
    return VALID_RANGES.includes(range as ValidRange);
  }
}
