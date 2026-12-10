import { env } from "../config/env.js";
import { pingMongo } from "../infra/mongo.js";
import { pingRedis } from "../infra/redis.js";
export async function checkHealth() {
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
//# sourceMappingURL=health.service.js.map