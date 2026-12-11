import { createSeatHoldLockPort } from "@btp/cache";
import { redis } from "./redis.js";

export const seatHoldLocks = createSeatHoldLockPort(redis);
