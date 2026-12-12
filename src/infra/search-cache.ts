import type { Redis } from "ioredis";
import type { SearchCachePort } from "@btp/modules";

export function createRedisSearchCache(client: Redis): SearchCachePort {
  return {
    async get(key) {
      return client.get(key);
    },
    async set(key, value, ttlSeconds) {
      await client.set(key, value, "EX", ttlSeconds);
    },
    async deleteByPrefix(prefix) {
      const pattern = `${prefix}*`;
      const stream = client.scanStream({ match: pattern, count: 100 });
      for await (const batch of stream as AsyncIterable<string[]>) {
        if (batch.length > 0) {
          await client.del(...batch);
        }
      }
    },
  };
}
