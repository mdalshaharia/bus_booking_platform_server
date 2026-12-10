import mongoose from "mongoose";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
export async function connectMongo() {
    mongoose.connection.on("connected", () => logger.info("MongoDB connected"));
    mongoose.connection.on("disconnected", () => logger.warn("MongoDB disconnected"));
    await mongoose.connect(env.MONGODB_URI, {
        serverSelectionTimeoutMS: 10_000,
    });
}
export async function disconnectMongo() {
    await mongoose.disconnect();
}
//# sourceMappingURL=mongo.js.map