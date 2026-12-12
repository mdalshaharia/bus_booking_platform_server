export function createRedisSearchCache(client) {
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
            for await (const batch of stream) {
                if (batch.length > 0) {
                    await client.del(...batch);
                }
            }
        },
    };
}
//# sourceMappingURL=search-cache.js.map