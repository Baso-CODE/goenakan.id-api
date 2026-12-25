import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/api-error";

export function errorMiddleware(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) { next(err); return; }
  const error = err as { code?: string; type?: string; status?: number; name?: string } | null;
  let status = 500;
  let message = "Internal server error";
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case "P2002": status = 409; message = "Unique constraint violation. A duplicate value exists."; break;
      case "P2003": status = 400; message = "Foreign key constraint violation."; break;
      case "P2025": status = 404; message = "Record not found"; break;
    }
  } else if (error?.name === "MulterError") {
    status = error.code === "LIMIT_UNEXPECTED_FILE" || error.code === "MISSING_FIELD_NAME" ? 400 : 413;
    message = status === 400 ? "Invalid upload field" : "Upload exceeds allowed limits";
  } else if (error?.type === "entity.too.large") {
    status = 413; message = "Request too large";
  } else if (error?.type === "entity.parse.failed") {
    status = 400; message = "Invalid request body";
  } else if (err instanceof ApiError && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    status = err.status; message = err.message || "Invalid request";
  } else if (typeof error?.status === "number" && Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
    status = error.status; message = "Invalid request";
  } else if (err instanceof ApiError && err.status === 503) {
    status = 503; message = "Service unavailable";
  }
  if (status >= 500) console.error("API request failed", { status });
  res.status(status).send({ message });
}
