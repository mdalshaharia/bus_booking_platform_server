import { rateLimit } from "express-rate-limit";
import { AppError } from "../lib/errors.js";
export function authRateLimit(options) {
    return rateLimit({
        windowMs: options.windowMs,
        limit: options.limit,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        keyGenerator: (req) => `${options.keyPrefix}:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`,
        handler: (_req, res, next) => {
            res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
            next(new AppError({
                code: "RATE_LIMIT_EXCEEDED",
                message: "Too many requests. Try again later.",
                httpStatus: 429,
                retryable: true,
                logLevel: "warn",
            }));
        },
    });
}
//# sourceMappingURL=rate-limit.js.map