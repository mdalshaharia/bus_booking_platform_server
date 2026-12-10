import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDatabase, disconnectDatabase, mongoose } from "@btp/db";

const runConcurrency = process.env.RUN_CONCURRENCY === "1";
const collectionName = "concurrency_test_seats";

describe.skipIf(!runConcurrency)("seat locking concurrency harness", () => {
  beforeAll(async () => {
    await connectDatabase(process.env.MONGODB_URI!);
    await mongoose.connection.collection(collectionName).deleteMany({});
  });

  afterAll(async () => {
    await mongoose.connection.collection(collectionName).deleteMany({});
    await disconnectDatabase();
  });

  it("allows exactly one winner when two clients race for the same seat", async () => {
    const seats = mongoose.connection.collection(collectionName);
    await seats.insertOne({ seatKey: "A1", status: "available", version: 0 });

    const tryAcquire = async (): Promise<boolean> => {
      const session = await mongoose.startSession();
      try {
        let won = false;
        await session.withTransaction(async () => {
          const result = await seats.updateOne(
            { seatKey: "A1", status: "available" },
            { $set: { status: "held" }, $inc: { version: 1 } },
            { session },
          );
          if (result.modifiedCount !== 1) {
            throw new Error("SEAT_ALREADY_HELD");
          }
          won = true;
        });
        return won;
      } catch {
        return false;
      } finally {
        await session.endSession();
      }
    };

    const results = await Promise.all([tryAcquire(), tryAcquire(), tryAcquire()]);
    const winners = results.filter(Boolean).length;

    expect(winners).toBe(1);

    const seat = await seats.findOne({ seatKey: "A1" });
    expect(seat?.status).toBe("held");
    expect(seat?.version).toBe(1);
  });
});
