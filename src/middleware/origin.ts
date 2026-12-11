import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";

export function requireTrustedOrigin(allowedOrigins: readonly string[]): RequestHandler {
  return (req, _res, next) => {
    const origin = req.header("origin");
    if (origin && !allowedOrigins.includes(origin)) {
      next(
        new AppError({
          code: "AUTHZ_ORIGIN",
          message: "Request origin is not allowed",
          httpStatus: 403,
          logLevel: "warn",
        }),
      );
      return;
    }
    next();
  };
}
