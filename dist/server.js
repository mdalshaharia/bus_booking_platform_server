import { createServer } from "node:http";
import { connectDatabase, disconnectDatabase } from "@btp/db";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
async function main() {
    await connectDatabase(env.MONGODB_URI);
    const server = createServer(createApp());
    server.listen(env.PORT, () => {
        logger.info({ port: env.PORT, env: env.NODE_ENV }, "api listening");
    });
    const shutdown = (signal) => {
        logger.info({ signal }, "shutting down");
        server.close(async () => {
            await disconnectDatabase();
            process.exit(0);
        });
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
}
main().catch((err) => {
    logger.error({ err }, "fatal startup error");
    process.exit(1);
});
//# sourceMappingURL=server.js.map