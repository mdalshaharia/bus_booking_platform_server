import type { RequestHandler } from "express";
import type { output, ZodTypeAny } from "zod";
import { AppError } from "../lib/errors.js";

function schemaError(issues: { path: (string | number)[]; message: string }[]): AppError {
  return new AppError({
    code: "VAL_SCHEMA",
    message: "Request validation failed",
    httpStatus: 400,
    details: issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
    logLevel: "warn",
  });
}

export function parseQuery<T extends ZodTypeAny>(schema: T, query: unknown): output<T> {
  const parsed = schema.safeParse(query ?? {});
  if (!parsed.success) {
    throw schemaError(parsed.error.issues);
  }
  return parsed.data;
}

export function validateBody(schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      next(schemaError(parsed.error.issues));
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function validateParams(schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      next(schemaError(parsed.error.issues));
      return;
    }
    next();
  };
}
