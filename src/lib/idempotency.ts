import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { IdempotencyRecord } from "@btp/db";
import { IdempotencyError } from "./errors.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const NON_IDEMPOTENT_PREFIXES = ["/api/v1/auth/"];

function hashRequest(method: string, path: string, body: unknown): string {
  return createHash("sha256")
    .update(method)
    .update("\n")
    .update(path)
    .update("\n")
    .update(JSON.stringify(body ?? {}))
    .digest("hex");
}

export function idempotency(): RequestHandler {
  return (req, res, next) => {
    void (async () => {
      if (
        !MUTATING_METHODS.has(req.method) ||
        NON_IDEMPOTENT_PREFIXES.some((prefix) => req.originalUrl.startsWith(prefix))
      ) {
        next();
        return;
      }

      const key = req.header("idempotency-key")?.trim();
      if (!key) {
        next(
          new IdempotencyError(
            "IDEMPOTENCY_KEY_REQUIRED",
            "Idempotency-Key header is required for mutating requests",
          ),
        );
        return;
      }

      const requestHash = hashRequest(req.method, req.originalUrl, req.body);
      const existing = await IdempotencyRecord.findOne({ key }).lean();

      if (existing) {
        if (existing.requestHash !== requestHash) {
          next(
            new IdempotencyError(
              "IDEMPOTENCY_MISMATCH",
              "Idempotency-Key was reused with a different request",
            ),
          );
          return;
        }

        res.setHeader("idempotent-replayed", "true");
        res.status(existing.statusCode).json(existing.responseBody);
        return;
      }

      const originalJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        void IdempotencyRecord.create({
          key,
          method: req.method,
          path: req.originalUrl,
          requestHash,
          statusCode: res.statusCode,
          responseBody: body,
        }).catch(() => undefined);
        return originalJson(body);
      }) as typeof res.json;

      next();
    })().catch(next);
  };
}
