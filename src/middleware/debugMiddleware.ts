import type { NextFunction, Request, Response } from "express";

// Never emit request body, uploaded file bytes, or credentials to logs.
export const debugMiddleware = (_req: Request, _res: Response, next: NextFunction) => next();
