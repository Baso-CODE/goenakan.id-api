import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/api-error";

export const parseFormData = (req: Request, _res: Response, next: NextFunction) => {
  const payload = req.body?.data;
  if (payload !== undefined) {
    try {
      if (typeof payload !== "string") throw new Error();
      const parsed = JSON.parse(payload);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      req.body = { ...req.body, ...parsed };
      delete req.body.data;
    } catch {
      next(new ApiError("Invalid JSON payload for product data.", 400));
      return;
    }
  }
  next();
};
