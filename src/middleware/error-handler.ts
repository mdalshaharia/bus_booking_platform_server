import type { ErrorRequestHandler } from "express";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";

interface BodyParserError extends Error {
  status?: number;
  type?: string;
}

function normalizeError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  const candidate = err as BodyParserError;
  if (candidate?.type === "entity.too.large") {
    return new AppError({
      code: "VAL_PAYLOAD_TOO_LARGE",
      message: "Request body is too large",
      httpStatus: 413,
      logLevel: "warn",
    });
  }

  if (candidate?.type === "entity.parse.failed") {
    return new AppError({
      code: "VAL_JSON",
      message: "Malformed JSON body",
      httpStatus: 400,
      logLevel: "warn",
    });
  }

  return new AppError({
    code: "INT_UNEXPECTED",
    message: "Something went wrong",
    httpStatus: 500,
    logLevel: "error",
    cause: err,
  });
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const appError = normalizeError(err);
  const safeError =
    err instanceof Error
      ? {
          name: err.name,
          message: err.message,
          stack: err.stack,
          code: (err as BodyParserError).type,
        }
      : { message: String(err) };

  logger[appError.logLevel](
    {
      err: safeError,
      code: appError.code,
      requestId: req.requestId,
      traceId: req.traceId,
      route: req.originalUrl,
    },
    "request failed",
  );

  res.status(appError.httpStatus).json({
    error: {
      code: appError.code,
      message: appError.message,
      details: appError.details,
      requestId: req.requestId,
      traceId: req.traceId,
    },
  });
};
