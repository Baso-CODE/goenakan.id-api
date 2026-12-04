import type { NextFunction, Request, Response } from "express";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { injectable } from "tsyringe";

import { NewsletterTokenDTO } from "./dto/newsletter-token.dto";
import { SubscribeNewsletterDTO } from "./dto/subscribe-newsletter.dto";
import { NewsletterService } from "./newsletter.service";

@injectable()
export class NewsletterController {
  constructor(private readonly newsletterService: NewsletterService) {}

  private isValidBody(body: unknown): boolean {
    return body !== null && typeof body === "object" && !Array.isArray(body);
  }

  subscribe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!this.isValidBody(req.body)) {
        res.status(400).json({
          success: false,
          message: "Invalid subscription data.",
        });

        return;
      }

      const dto = plainToInstance(SubscribeNewsletterDTO, req.body);

      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });

      if (errors.length > 0) {
        res.status(400).json({
          success: false,
          message: "Invalid subscription data.",
        });

        return;
      }

      await this.newsletterService.subscribe(dto);

      res.status(202).json({
        success: true,
        message: "Subscription request received.",
      });
    } catch (error) {
      next(error);
    }
  };

  confirm = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!this.isValidBody(req.body)) {
        res.status(400).json({
          success: false,
          message: "Invalid confirmation token.",
        });

        return;
      }

      const dto = plainToInstance(NewsletterTokenDTO, req.body);

      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });

      if (errors.length > 0) {
        res.status(400).json({
          success: false,
          message: "Invalid confirmation token.",
        });

        return;
      }

      const result = await this.newsletterService.confirmSubscription(
        dto.token,
      );

      res.status(200).json({
        success: true,
        message: "Subscription confirmed.",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  unsubscribe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!this.isValidBody(req.body)) {
        res.status(400).json({
          success: false,
          message: "Invalid unsubscribe token.",
        });

        return;
      }

      const dto = plainToInstance(NewsletterTokenDTO, req.body);

      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });

      if (errors.length > 0) {
        res.status(400).json({
          success: false,
          message: "Invalid unsubscribe token.",
        });

        return;
      }

      await this.newsletterService.unsubscribe(dto.token);

      res.status(200).json({
        success: true,
        message: "Unsubscribe request processed.",
      });
    } catch (error) {
      next(error);
    }
  };
}
