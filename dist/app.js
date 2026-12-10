import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { env } from "./config/env.js";
import { AppError } from "./lib/errors.js";
import { idempotency } from "./lib/idempotency.js";
import { logger } from "./lib/logger.js";
const requestId = (req, res, next) => {
    const incoming = req.header("x-request-id");
    req.requestId = incoming && incoming.length <= 128 ? incoming : randomUUID();
    res.setHeader("x-request-id", req.requestId);
    next();
};
export function createApp() {
    const app = express();
    app.set("trust proxy", env.TRUST_PROXY);
    app.disable("x-powered-by");
    app.use(requestId);
    app.use(pinoHttp({
        logger,
        genReqId: (_req, res) => String(res.getHeader("x-request-id") ?? ""),
        autoLogging: { ignore: (req) => req.url === "/health" },
        redact: {
            paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "res.headers['set-cookie']",
                "req.headers['idempotency-key']",
            ],
            censor: "[REDACTED]",
        },
    }));
    app.use(helmet());
    app.use(cors({ origin: env.corsOrigins, credentials: true }));
    app.use(express.json({ limit: "256kb" }));
    app.use(rateLimit({
        windowMs: env.RATE_LIMIT_WINDOW_MS,
        limit: env.RATE_LIMIT_MAX,
        standardHeaders: "draft-7",
        legacyHeaders: false,
    }));
    app.use(idempotency());
    app.get("/health", (_req, res) => {
        res.json({ status: "ok", uptime: process.uptime() });
    });
    app.use((_req, res) => {
        res.status(404).json({
            error: {
                code: "NOT_FOUND",
                message: "Route not found",
                requestId: _req.requestId,
            },
        });
    });
    const errorHandler = (err, req, res, _next) => {
        const isAppError = err instanceof AppError;
        const status = isAppError ? err.httpStatus : 500;
        const log = isAppError ? err.logLevel : "error";
        logger[log]({ err, requestId: req.requestId }, "request failed");
        res.status(status).json({
            error: {
                code: isAppError ? err.code : "INTERNAL_ERROR",
                message: isAppError ? err.message : "Something went wrong",
                details: isAppError ? err.details : undefined,
                requestId: req.requestId,
                traceId: req.header("x-trace-id"),
            },
        });
    };
    app.use(errorHandler);
    return app;
}
//# sourceMappingURL=app.js.map