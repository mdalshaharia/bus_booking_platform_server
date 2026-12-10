import { createRedisClient } from "@btp/cache";
import { env } from "../config/env.js";
import type { DependencyHealth } from "../health/types.js";
import { logger } from "../lib/logger.js";
import { withTimeout } from "../lib/with-timeout.js";

export const redis = createRedisClient(env.REDIS_URL, {
  connectTimeout: 5_000,
  enableOfflineQueue: false,
  retryStrategy: (times) => Math.min(times * 500, 5_000),
});

redis.on("connect", () => {
  logger.info("redis connected");
});

redis.on("ready", () => {
  logger.info("redis ready");
});

redis.on("end", () => {
  logger.warn("redis connection closed");
});

redis.on("error", (err) => {
  const detail = err as NodeJS.ErrnoException & { errors?: Array<{ code?: string }> };
  logger.warn(
    { code: detail.code, message: detail.message, errors: detail.errors?.map((e) => e.code) },
    "redis error",
  );
});

export async function pingRedis(timeoutMs = 1_000): Promise<DependencyHealth> {
  if (redis.status !== "ready") {
    return { status: "down" };
  }

  const startedAt = Date.now();
  try {
    const pong = await withTimeout(redis.ping(), timeoutMs, "Redis ping timed out");
    return pong === "PONG"
      ? { status: "up", latencyMs: Date.now() - startedAt }
      : { status: "down" };
  } catch {
    return { status: "down" };
  }
}

export async function disconnectRedis(): Promise<void> {
  if (redis.status === "end") return;

  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }
}
