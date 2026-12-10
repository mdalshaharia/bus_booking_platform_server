import { connectDatabase, disconnectDatabase, mongoose } from "@btp/db";
import type { DependencyHealth } from "../health/types.js";
import { withTimeout } from "../lib/with-timeout.js";

export async function connectMongo(uri: string): Promise<void> {
  await connectDatabase(uri);
}

export async function disconnectMongo(): Promise<void> {
  await disconnectDatabase();
}

export async function pingMongo(timeoutMs = 1_000): Promise<DependencyHealth> {
  const db = mongoose.connection.db;
  if (mongoose.connection.readyState !== 1 || !db) {
    return { status: "down" };
  }

  const startedAt = Date.now();
  try {
    await withTimeout(db.admin().ping(), timeoutMs, "MongoDB ping timed out");
    return { status: "up", latencyMs: Date.now() - startedAt };
  } catch {
    return { status: "down" };
  }
}
