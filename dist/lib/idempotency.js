import { createHash } from "node:crypto";
import { IdempotencyRecord } from "@btp/db";
import { getActorFromAccess, verifyAccessToken } from "@btp/modules";
import { IdempotencyError } from "./errors.js";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const NON_IDEMPOTENT_PREFIXES = ["/api/v1/auth/"];
function hashRequest(method, path, body) {
    return createHash("sha256")
        .update(method)
        .update("\n")
        .update(path)
        .update("\n")
        .update(JSON.stringify(body ?? {}))
        .digest("hex");
}
async function resolveActorScope(req) {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) {
        return null;
    }
    const token = header.slice("Bearer ".length).trim();
    if (!token) {
        return null;
    }
    try {
        const actor = await getActorFromAccess(verifyAccessToken(token));
        return `${actor.type}:${actor.id}`;
    }
    catch {
        return null;
    }
}
export function idempotency() {
    return (req, res, next) => {
        void (async () => {
            if (!MUTATING_METHODS.has(req.method) ||
                NON_IDEMPOTENT_PREFIXES.some((prefix) => req.originalUrl.startsWith(prefix))) {
                next();
                return;
            }
            const scope = await resolveActorScope(req);
            if (!scope) {
                next();
                return;
            }
            const key = req.header("idempotency-key")?.trim();
            if (!key) {
                next(new IdempotencyError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header is required for mutating requests"));
                return;
            }
            const requestHash = hashRequest(req.method, req.originalUrl, req.body);
            try {
                await IdempotencyRecord.create({
                    key,
                    tenantId: scope,
                    method: req.method,
                    path: req.originalUrl,
                    requestHash,
                    statusCode: 0,
                    responseBody: null,
                });
            }
            catch (error) {
                if (error.code !== 11000) {
                    throw error;
                }
                const existing = await IdempotencyRecord.findOne({ key, tenantId: scope }).lean();
                if (!existing) {
                    throw error;
                }
                if (existing.requestHash !== requestHash) {
                    next(new IdempotencyError("IDEMPOTENCY_MISMATCH", "Idempotency-Key was reused with a different request"));
                    return;
                }
                if (existing.statusCode === 0) {
                    next(new IdempotencyError("IDEMPOTENCY_IN_PROGRESS", "A request with this Idempotency-Key is already in progress; retry shortly"));
                    return;
                }
                res.setHeader("idempotent-replayed", "true");
                res.status(existing.statusCode).json(existing.responseBody);
                return;
            }
            const originalJson = res.json.bind(res);
            res.json = ((body) => {
                if (res.statusCode < 300) {
                    void IdempotencyRecord.findOneAndUpdate({ key, tenantId: scope, statusCode: 0 }, { $set: { statusCode: res.statusCode, responseBody: body } }).catch(() => undefined);
                }
                else {
                    void IdempotencyRecord.deleteOne({ key, tenantId: scope, statusCode: 0 }).catch(() => undefined);
                }
                return originalJson(body);
            });
            next();
        })().catch(next);
    };
}
//# sourceMappingURL=idempotency.js.map