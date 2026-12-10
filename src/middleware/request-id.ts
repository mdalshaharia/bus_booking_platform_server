import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";

declare module "express-serve-static-core" {
  interface Request {
    requestId: string;
    traceId: string;
  }
}

const MAX_HEADER_ID_LENGTH = 128;

function headerId(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_HEADER_ID_LENGTH ? trimmed : fallback;
}

export const requestId: RequestHandler = (req, res, next) => {
  req.requestId = headerId(req.header("x-request-id"), randomUUID());
  req.traceId = headerId(req.header("x-trace-id"), req.requestId);
  res.setHeader("x-request-id", req.requestId);
  res.setHeader("x-trace-id", req.traceId);
  next();
};
