import { connectDatabase, disconnectDatabase, mongoose } from "@btp/db";
import { withTimeout } from "../lib/with-timeout.js";
export async function connectMongo(uri) {
    await connectDatabase(uri);
}
export async function disconnectMongo() {
    await disconnectDatabase();
}
export async function pingMongo(timeoutMs = 1_000) {
    const db = mongoose.connection.db;
    if (mongoose.connection.readyState !== 1 || !db) {
        return { status: "down" };
    }
    const startedAt = Date.now();
    try {
        await withTimeout(db.admin().ping(), timeoutMs, "MongoDB ping timed out");
        return { status: "up", latencyMs: Date.now() - startedAt };
    }
    catch {
        return { status: "down" };
    }
}
//# sourceMappingURL=mongo.js.map