import { env } from "../config/env.js";
import { pingMongo } from "../infra/mongo.js";
import { pingRedis } from "../infra/redis.js";
import type { HealthReport } from "./types.js";

export async function checkHealth(): Promise<HealthReport> {
  const [mongodb, redis] = await Promise.all([pingMongo(), pingRedis()]);
  const healthy = mongodb.status === "up" && redis.status === "up";

  return {
    status: healthy ? "ok" : "degraded",
    service: env.SERVICE_NAME,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    dependencies: { mongodb, redis },
  };
}
