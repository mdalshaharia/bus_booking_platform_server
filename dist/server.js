import { createServer } from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { connectMongo, disconnectMongo } from "./infra/mongo.js";
import { disconnectRedis, redis } from "./infra/redis.js";
import { logger } from "./lib/logger.js";
function closeServer(server) {
    return new Promise((resolve, reject) => {
        server.close((err) => {
            if (err)
                reject(err);
            else
                resolve();
        });
        server.closeIdleConnections();
    });
}
async function main() {
    await connectMongo(env.MONGODB_URI);
    logger.info("mongodb connected");
    const server = createServer(createApp());
    server.listen(env.PORT, () => {
        logger.info({ port: env.PORT, env: env.NODE_ENV, redisStatus: redis.status }, "api listening");
    });
    let shuttingDown = false;
    const shutdown = async (signal, exitCode = 0) => {
        if (shuttingDown)
            return;
        shuttingDown = true;
        logger.info({ signal }, "shutdown started");
        const forceExit = setTimeout(() => {
            logger.error({ timeoutMs: env.SHUTDOWN_TIMEOUT_MS }, "shutdown timed out; forcing exit");
            process.exit(1);
        }, env.SHUTDOWN_TIMEOUT_MS);
        forceExit.unref();
        try {
            await closeServer(server);
            logger.info("http server closed");
            await disconnectRedis();
            logger.info("redis disconnected");
            await disconnectMongo();
            logger.info("mongodb disconnected");
            clearTimeout(forceExit);
            process.exit(exitCode);
        }
        catch (err) {
            clearTimeout(forceExit);
            logger.error({ err }, "graceful shutdown failed");
            process.exit(1);
        }
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("uncaughtException", (err) => {
        logger.fatal({ err }, "uncaught exception");
        void shutdown("uncaughtException", 1);
    });
    process.on("unhandledRejection", (reason) => {
        logger.fatal({ err: reason }, "unhandled rejection");
        void shutdown("unhandledRejection", 1);
    });
}
main().catch((err) => {
    logger.fatal({ err }, "fatal startup error");
    process.exit(1);
});
//# sourceMappingURL=server.js.map