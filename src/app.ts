import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import {
  configurePaymentGateways,
  configureSearchRuntime,
  initIdentityService,
} from "@btp/modules";
import { pinoHttp } from "pino-http";
import { authConfig } from "./config/auth.js";
import { env } from "./config/env.js";
import { createV1Router } from "./http/v1.js";
import { redis } from "./infra/redis.js";
import { createRedisSearchCache } from "./infra/search-cache.js";
import { idempotency } from "./lib/idempotency.js";
import { logger } from "./lib/logger.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFound } from "./middleware/not-found.js";
import { requestId } from "./middleware/request-id.js";

const BODY_LIMIT = "256kb";

const corsMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const corsAllowedHeaders = [
  "Content-Type",
  "Authorization",
  "Idempotency-Key",
  "X-Request-Id",
  "X-Trace-Id",
  "X-Device-Id",
  "X-CSRF-Token",
  "Accept-Language",
];
const corsExposedHeaders = ["X-Request-Id", "X-Trace-Id", "Idempotent-Replayed", "Retry-After"];

export function createApp() {
  initIdentityService(authConfig);
  configurePaymentGateways({
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET ?? "mock-webhook-secret-dev-only",
    enabledGateways: env.PAYMENT_ENABLED_GATEWAYS.split(",")
      .map((value) => value.trim())
      .filter(Boolean) as Array<
      "mock" | "bkash" | "nagad" | "rocket" | "upay" | "sslcommerz" | "card"
    >,
    allowedReturnOrigins: env.corsOrigins,
  });
  configureSearchRuntime({
    cache: env.SEARCH_CACHE_TTL_SEC > 0 ? createRedisSearchCache(redis) : null,
    ttlSeconds: env.SEARCH_CACHE_TTL_SEC,
  });
  const app = express();

  app.set("trust proxy", env.TRUST_PROXY);
  app.disable("x-powered-by");

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => String(res.getHeader("x-request-id") ?? ""),
      autoLogging: { ignore: (req) => req.url === "/api/v1/health" },
      customProps: (req) => {
        const traced = req as typeof req & { requestId?: string; traceId?: string };
        return { requestId: traced.requestId, traceId: traced.traceId };
      },
    }),
  );

  app.use(helmet());
  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: true,
      methods: corsMethods,
      allowedHeaders: corsAllowedHeaders,
      exposedHeaders: corsExposedHeaders,
      maxAge: 600,
    }),
  );
  app.use(
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      limit: env.RATE_LIMIT_MAX,
      standardHeaders: "draft-7",
      legacyHeaders: false,
    }),
  );
  // Webhook callbacks may be form-encoded (e.g. aggregator callbacks):
  // capture raw bytes for that prefix regardless of content type.
  app.use("/api/v1/webhooks", express.raw({ type: () => true, limit: BODY_LIMIT }));
  app.use(
    express.json({
      limit: BODY_LIMIT,
      verify: (req, _res, buf) => {
        (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: BODY_LIMIT }));
  app.use(cookieParser());
  app.use(idempotency());

  app.use("/api/v1", createV1Router());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
