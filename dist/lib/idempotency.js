import { createHash } from "node:crypto";
import { IdempotencyRecord } from "@btp/db";
import { IdempotencyError } from "./errors.js";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
function hashRequest(method, path, body) {
    return createHash("sha256")
        .update(method)
        .update("\n")
        .update(path)
        .update("\n")
        .update(JSON.stringify(body ?? {}))
        .digest("hex");
}
export function idempotency() {
    return (req, res, next) => {
        void (async () => {
            if (!MUTATING_METHODS.has(req.method)) {
                next();
                return;
            }
            const key = req.header("idempotency-key")?.trim();
            if (!key) {
                next(new IdempotencyError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header is required for mutating requests"));
                return;
            }
            const requestHash = hashRequest(req.method, req.originalUrl, req.body);
            const existing = await IdempotencyRecord.findOne({ key }).lean();
            if (existing) {
                if (existing.requestHash !== requestHash) {
                    next(new IdempotencyError("IDEMPOTENCY_MISMATCH", "Idempotency-Key was reused with a different request"));
                    return;
                }
                res.setHeader("idempotent-replayed", "true");
                res.status(existing.statusCode).json(existing.responseBody);
                return;
            }
            const originalJson = res.json.bind(res);
            res.json = ((body) => {
                void IdempotencyRecord.create({
                    key,
                    method: req.method,
                    path: req.originalUrl,
                    requestHash,
                    statusCode: res.statusCode,
                    responseBody: body,
                }).catch(() => undefined);
                return originalJson(body);
            });
            next();
        })().catch(next);
    };
}
//# sourceMappingURL=idempotency.js.map