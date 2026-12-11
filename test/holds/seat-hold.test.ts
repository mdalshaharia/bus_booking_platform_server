import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRedisClient, createSeatHoldLockPort, type SeatHoldLockPort } from "@btp/cache";
import {
  acquireSeatHold,
  expireSeatHolds,
  extendSeatHold,
  getSeatHold,
  getTripHoldContext,
  hashPassword,
  listMySeatHolds,
  releaseSeatHold,
  type SeatHoldActor,
} from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryReplSet;
let db: DbModule;
let app: Express;

let operatorId: string;
let routeId: string;
let busId: string;
let ownerToken: string;
let counterToken: string;
let counterUserId: string;
let passengerAToken: string;
let passengerBToken: string;
let passengerCToken: string;
let passengerAId: string;
let passengerBId: string;

const PASSWORD = "StrongPassword123";
const SEAT_KEYS = ["1A", "1B", "1C", "2A", "2B", "2C"];

function key(): string {
  return randomUUID();
}

function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

async function loginStaff(identifier: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/staff/login")
    .send({ identifier, password: PASSWORD });
  expect(response.status).toBe(200);
  return response.body.data.accessToken as string;
}

async function loginPassenger(mobile: string): Promise<{ token: string; id: string }> {
  const requested = await request(app).post("/api/v1/auth/passenger/otp/request").send({ mobile });
  expect(requested.status).toBe(200);
  const event = await db.OutboxEvent.findOne({
    type: "PassengerOtpRequested",
    "payload.mobile": mobile,
  })
    .sort({ createdAt: -1 })
    .lean()
    .exec();
  expect(event).toBeTruthy();
  const code = (event!.payload as { code: string }).code;
  const verified = await request(app)
    .post("/api/v1/auth/passenger/otp/verify")
    .send({ mobile, code });
  expect(verified.status).toBe(200);
  return {
    token: verified.body.data.accessToken as string,
    id: verified.body.data.user.id as string,
  };
}

function objectId(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

async function createOpenTrip(): Promise<string> {
  const created = await request(app)
    .post(`/api/v1/operators/${operatorId}/trips`)
    .set(auth(ownerToken))
    .set("Idempotency-Key", key())
    .send({
      routeId,
      busId,
      departureAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
  expect(created.status).toBe(201);
  const tripId = created.body.data.trip.id as string;
  const opened = await request(app)
    .patch(`/api/v1/operators/${operatorId}/trips/${tripId}/status`)
    .set(auth(ownerToken))
    .set("Idempotency-Key", key())
    .send({ status: "open" });
  expect(opened.status).toBe(200);
  return tripId;
}

async function createDraftTrip(): Promise<string> {
  const created = await request(app)
    .post(`/api/v1/operators/${operatorId}/trips`)
    .set(auth(ownerToken))
    .set("Idempotency-Key", key())
    .send({
      routeId,
      busId,
      departureAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
  expect(created.status).toBe(201);
  return created.body.data.trip.id as string;
}

interface HoldResponse {
  status: number;
  body: {
    data?: {
      holdRef: string;
      tripId: string;
      seatKeys: string[];
      status: string;
      expiresAt: string;
      extensionsUsed: number;
      remainingSeconds: number;
    };
    error?: { code: string; details?: unknown };
  };
}

function acquireViaApi(
  token: string,
  tripId: string,
  seatKeys: string[],
  idempotencyKey: string = key(),
): Promise<HoldResponse> {
  return request(app)
    .post(`/api/v1/trips/${tripId}/holds`)
    .set(auth(token))
    .set("Idempotency-Key", idempotencyKey)
    .send({ seatKeys }) as Promise<HoldResponse>;
}

async function makeHoldDue(holdRef: string): Promise<void> {
  const past = new Date(Date.now() - 60_000);
  const hold = await db.SeatHold.findOne({ holdRef }).lean();
  expect(hold).toBeTruthy();
  await db.SeatHold.updateOne({ _id: hold!._id }, { $set: { expiresAt: past } });
  await db.TripSeat.updateMany(
    { tripId: hold!.tripId, holdId: hold!._id },
    { $set: { holdExpiresAt: past } },
  );
}

async function expectNoDoubleHold(tripId: string): Promise<void> {
  const activeHolds = await db.SeatHold.find({ tripId, status: "active" }).lean();
  const claimed: string[] = [];
  for (const hold of activeHolds) {
    claimed.push(...hold.seatKeys);
  }
  expect(new Set(claimed).size).toBe(claimed.length);

  const heldSeats = await db.TripSeat.find({ tripId, status: "held" }).lean();
  const activeIds = new Set(activeHolds.map((hold) => hold._id.toString()));
  for (const seat of heldSeats) {
    expect(seat.holdId).toBeTruthy();
    expect(activeIds.has(seat.holdId!.toString())).toBe(true);
  }
}

class FakeSeatHoldLocks implements SeatHoldLockPort {
  private readonly seats = new Map<string, { token: string; expiresAt: number }>();
  degraded = false;

  private entry(tenantId: string, tripId: string, seatKey: string): string {
    return `${tenantId}:${tripId}:${seatKey}`;
  }

  private live(key: string): string | null {
    const entry = this.seats.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.seats.delete(key);
      return null;
    }
    return entry.token;
  }

  async tryAcquire(args: {
    tenantId: string;
    tripId: string;
    seatKeys: readonly string[];
    holdRef: string;
    ttlMs: number;
  }) {
    if (this.degraded) return { acquired: false, conflictSeatKeys: [], degraded: true };
    const conflicts: string[] = [];
    for (const seatKey of args.seatKeys) {
      const owner = this.live(this.entry(args.tenantId, args.tripId, seatKey));
      if (owner && owner !== args.holdRef) conflicts.push(seatKey);
    }
    if (conflicts.length > 0) {
      return { acquired: false, conflictSeatKeys: conflicts, degraded: false };
    }
    for (const seatKey of args.seatKeys) {
      this.seats.set(this.entry(args.tenantId, args.tripId, seatKey), {
        token: args.holdRef,
        expiresAt: Date.now() + args.ttlMs,
      });
    }
    return { acquired: true, conflictSeatKeys: [], degraded: false };
  }

  async adopt(args: {
    tenantId: string;
    tripId: string;
    seatKeys: readonly string[];
    holdRef: string;
    ttlMs: number;
  }) {
    if (this.degraded) return { adopted: false, degraded: true };
    for (const seatKey of args.seatKeys) {
      const mapKey = this.entry(args.tenantId, args.tripId, seatKey);
      const current = this.live(mapKey);
      if (!current || current === args.holdRef) {
        this.seats.set(mapKey, {
          token: args.holdRef,
          expiresAt: Date.now() + args.ttlMs,
        });
      }
    }
    return { adopted: true, degraded: false };
  }

  async release(args: {
    tenantId: string;
    tripId: string;
    seatKeys: readonly string[];
    holdRef: string;
  }) {
    if (this.degraded) return { released: 0, degraded: true };
    let released = 0;
    for (const seatKey of args.seatKeys) {
      const mapKey = this.entry(args.tenantId, args.tripId, seatKey);
      if (this.live(mapKey) === args.holdRef) {
        this.seats.delete(mapKey);
        released += 1;
      }
    }
    return { released, degraded: false };
  }

  async extend(args: {
    tenantId: string;
    tripId: string;
    seatKeys: readonly string[];
    holdRef: string;
    ttlMs: number;
  }) {
    if (this.degraded) return { extended: false, degraded: true };
    for (const seatKey of args.seatKeys) {
      const mapKey = this.entry(args.tenantId, args.tripId, seatKey);
      if (this.live(mapKey) !== args.holdRef) {
        return { extended: false, degraded: false };
      }
    }
    for (const seatKey of args.seatKeys) {
      this.seats.set(this.entry(args.tenantId, args.tripId, seatKey), {
        token: args.holdRef,
        expiresAt: Date.now() + args.ttlMs,
      });
    }
    return { extended: true, degraded: false };
  }

  async check(args: { tenantId: string; tripId: string; seatKeys: readonly string[] }) {
    if (this.degraded) {
      const owners: Record<string, string | null> = {};
      for (const seatKey of args.seatKeys) owners[seatKey] = null;
      return { owners, degraded: true };
    }
    const owners: Record<string, string | null> = {};
    for (const seatKey of args.seatKeys) {
      owners[seatKey] = this.live(this.entry(args.tenantId, args.tripId, seatKey));
    }
    return { owners, degraded: false };
  }
}

function passengerActor(id: string): SeatHoldActor {
  return {
    id,
    type: "passenger",
    roleKeys: ["passenger"],
    tenantId: null,
    branchId: null,
    sessionId: objectId(),
  };
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = mongo.getUri();
  process.env.LOG_LEVEL = "fatal";
  process.env.RATE_LIMIT_MAX = "100000";
  process.env.AUTH_LOGIN_RATE_MAX = "100000";
  process.env.AUTH_OTP_REQUEST_RATE_MAX = "100000";
  process.env.AUTH_OTP_VERIFY_RATE_MAX = "100000";
  process.env.AUTH_REFRESH_RATE_MAX = "100000";
  process.env.AUTH_REFRESH_COOKIE_SECURE = "false";
  process.env.AUTH_MFA_ENFORCE = "false";

  db = await import("@btp/db");
  await db.connectDatabase(process.env.MONGODB_URI!);
  const { createApp } = await import("../../src/app.js");
  app = createApp();
}, 180_000);

afterAll(async () => {
  await db.disconnectDatabase();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    db.User.deleteMany({}),
    db.Session.deleteMany({}),
    db.Passenger.deleteMany({}),
    db.OtpRequest.deleteMany({}),
    db.Operator.deleteMany({}),
    db.Bus.deleteMany({}),
    db.Route.deleteMany({}),
    db.Trip.deleteMany({}),
    db.TripSeat.deleteMany({}),
    db.SeatHold.deleteMany({}),
    db.SeatLayout.deleteMany({}),
    db.SeatLayoutVersion.deleteMany({}),
    db.OutboxEvent.deleteMany({}),
    db.IdempotencyRecord.deleteMany({}),
  ]);

  const operator = await db.Operator.create({
    slug: "operator-a",
    name: { bn: "অপারেটর এ", en: "Operator A" },
    status: "active",
  });
  operatorId = operator._id.toString();

  const layout = await db.SeatLayout.create({
    tenantId: operatorId,
    name: "six",
    currentVersion: 1,
  });
  await db.SeatLayoutVersion.create({
    tenantId: operatorId,
    layoutId: layout._id,
    version: 1,
    grid: { rows: 2, cols: 3, aisleAfterCol: null },
    cells: SEAT_KEYS.map((seatKey, index) => ({
      key: seatKey,
      row: index < 3 ? 1 : 2,
      col: (index % 3) + 1,
      kind: "seat" as const,
      seatType: "window" as const,
      attributes: [],
    })),
    seatKeys: SEAT_KEYS,
  });
  const layoutVersion = await db.SeatLayoutVersion.findOne({ tenantId: operatorId }).lean();
  const bus = await db.Bus.create({
    tenantId: operatorId,
    registrationNo: "DHAKA-HOLD-1",
    make: "Hino",
    model: "AK",
    busType: "ac",
    layoutVersionId: layoutVersion!._id,
  });
  busId = bus._id.toString();

  const origin = objectId();
  const destination = objectId();
  const route = await db.Route.create({
    tenantId: operatorId,
    name: "Dhaka - Chattogram",
    originLocationId: origin,
    destinationLocationId: destination,
    durationMin: 120,
    stops: [
      { seq: 0, locationId: origin, offsetMin: 0, canBoard: true, canDrop: false },
      { seq: 1, locationId: destination, offsetMin: 120, canBoard: false, canDrop: true },
    ],
  });
  routeId = route._id.toString();

  const owner = await db.User.create({
    tenantId: operatorId,
    kind: "staff",
    email: "owner@example.com",
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys: ["owner"],
    status: "active",
    primaryOwner: true,
    branchId: null,
  });
  const counter = await db.User.create({
    tenantId: operatorId,
    kind: "staff",
    email: "counter@example.com",
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys: ["counter_staff"],
    status: "active",
    primaryOwner: false,
    branchId: objectId(),
  });
  counterUserId = counter._id.toString();

  ownerToken = await loginStaff(owner.email);
  counterToken = await loginStaff(counter.email);
  const passengerA = await loginPassenger("+8801711000001");
  const passengerB = await loginPassenger("+8801711000002");
  const passengerC = await loginPassenger("+8801711000003");
  passengerAToken = passengerA.token;
  passengerBToken = passengerB.token;
  passengerCToken = passengerC.token;
  passengerAId = passengerA.id;
  passengerBId = passengerB.id;
}, 120_000);

describe("acquire, status, list and release", () => {
  it("acquires multiple seats atomically and exposes ownership-scoped status", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    expect(acquired.status).toBe(201);
    expect(acquired.body.data!.holdRef).toMatch(/^HLD-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(acquired.body.data!.seatKeys).toEqual(["1A", "1B"]);
    expect(acquired.body.data!.status).toBe("active");
    expect(acquired.body.data!.remainingSeconds).toBeGreaterThan(0);
    expect(acquired.body.data!.remainingSeconds).toBeLessThanOrEqual(480);

    const hold = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(hold).toBeTruthy();
    expect(hold!.ownerId.toString()).toBe(passengerAId);
    expect(hold!.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const heldSeats = await db.TripSeat.find({ tripId, status: "held" }).lean();
    expect(heldSeats.map((seat) => seat.seatKey).sort()).toEqual(["1A", "1B"]);
    for (const seat of heldSeats) {
      expect(seat.holdId!.toString()).toBe(hold!._id.toString());
      expect(seat.holdExpiresAt!.getTime()).toBe(hold!.expiresAt.getTime());
    }

    const status = await request(app)
      .get(`/api/v1/holds/${acquired.body.data!.holdRef}`)
      .set(auth(passengerAToken));
    expect(status.status).toBe(200);
    expect(status.body.data.status).toBe("active");
    expect(status.body.data.seatKeys).toEqual(["1A", "1B"]);

    const otherStatus = await request(app)
      .get(`/api/v1/holds/${acquired.body.data!.holdRef}`)
      .set(auth(passengerBToken));
    expect(otherStatus.status).toBe(403);
    expect(otherStatus.body.error.code).toBe("AUTHZ_FORBIDDEN");
  });

  it("lists only the caller's active holds and releases idempotently", async () => {
    const tripId = await createOpenTrip();
    const first = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const second = await acquireViaApi(passengerAToken, tripId, ["1B"]);
    const other = await acquireViaApi(passengerBToken, tripId, ["2A"]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(other.status).toBe(201);

    const mine = await request(app).get("/api/v1/holds").set(auth(passengerAToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.holds.map((hold: { holdRef: string }) => hold.holdRef).sort()).toEqual(
      [first.body.data!.holdRef, second.body.data!.holdRef].sort(),
    );

    const wrongUser = await request(app)
      .delete(`/api/v1/holds/${first.body.data!.holdRef}`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key());
    expect(wrongUser.status).toBe(403);

    const released = await request(app)
      .delete(`/api/v1/holds/${first.body.data!.holdRef}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(released.status).toBe(200);
    expect(released.body.data.status).toBe("released");

    const releasedAgain = await request(app)
      .delete(`/api/v1/holds/${first.body.data!.holdRef}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(releasedAgain.status).toBe(200);
    expect(releasedAgain.body.data.status).toBe("released");

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
    expect(seat!.holdId).toBeNull();

    const reacquired = await acquireViaApi(passengerBToken, tripId, ["1A"]);
    expect(reacquired.status).toBe(201);

    const afterRelease = await request(app).get("/api/v1/holds").set(auth(passengerAToken));
    expect(afterRelease.body.data.holds).toHaveLength(1);
  });

  it("requires authentication and an idempotency key", async () => {
    const tripId = await createOpenTrip();
    const unauthenticated = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1A"] });
    expect(unauthenticated.status).toBe(401);

    const noKey = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerAToken))
      .send({ seatKeys: ["1A"] });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("returns 404 for unknown holds and seats", async () => {
    const tripId = await createOpenTrip();
    const unknownHold = await request(app)
      .get(`/api/v1/holds/HLD-01AAAAAAAAAAAAAAAAAAAAAAAA`)
      .set(auth(passengerAToken));
    expect(unknownHold.status).toBe(404);
    expect(unknownHold.body.error.code).toBe("NF_HOLD");

    const unknownSeat = await acquireViaApi(passengerAToken, tripId, ["9Z"]);
    expect(unknownSeat.status).toBe(404);
    expect(unknownSeat.body.error.code).toBe("NF_SEAT");
  });

  it("allows counter staff to hold for their own tenant only", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(counterToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);

    const hold = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(hold!.ownerId.toString()).toBe(counterUserId);
    expect(hold!.ownerType).toBe("counter_staff");
    expect(hold!.channel).toBe("counter");

    const passengerRelease = await request(app)
      .delete(`/api/v1/holds/${acquired.body.data!.holdRef}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(passengerRelease.status).toBe(403);
  });
});

describe("concurrency", () => {
  it("allows exactly one winner when users race for the same seat", async () => {
    const tripId = await createOpenTrip();
    const results = await Promise.all([
      acquireViaApi(passengerAToken, tripId, ["1A"]),
      acquireViaApi(passengerBToken, tripId, ["1A"]),
      acquireViaApi(passengerCToken, tripId, ["1A"]),
      acquireViaApi(counterToken, tripId, ["1A"]),
    ]);

    const successes = results.filter((result) => result.status === 201);
    const conflicts = results.filter((result) => result.status === 409);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(3);
    for (const conflicted of conflicts) {
      expect(conflicted.body.error!.code).toBe("SEAT_UNAVAILABLE");
    }
    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);
    await expectNoDoubleHold(tripId);
  });

  it("keeps overlapping seat groups disjoint under concurrent requests", async () => {
    const tripId = await createOpenTrip();
    const results = await Promise.all([
      acquireViaApi(passengerAToken, tripId, ["1A", "1B"]),
      acquireViaApi(passengerBToken, tripId, ["1B", "1C"]),
      acquireViaApi(passengerCToken, tripId, ["1C", "2A"]),
      acquireViaApi(counterToken, tripId, ["1A", "2A"]),
    ]);

    const successes = results.filter((result) => result.status === 201);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    const claimedSeats = successes.flatMap((result) => result.body.data!.seatKeys);
    expect(new Set(claimedSeats).size).toBe(claimedSeats.length);
    await expectNoDoubleHold(tripId);
  });

  it("acquires no seats when one seat in a group is unavailable", async () => {
    const tripId = await createOpenTrip();
    const held = await acquireViaApi(passengerAToken, tripId, ["1B"]);
    expect(held.status).toBe(201);

    const attempted = await acquireViaApi(passengerBToken, tripId, ["1A", "1B"]);
    expect(attempted.status).toBe(409);
    expect(attempted.body.error!.code).toBe("SEAT_UNAVAILABLE");

    const freeSeat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(freeSeat!.status).toBe("available");
    expect(freeSeat!.holdId).toBeNull();
    expect(await db.SeatHold.countDocuments({ ownerId: passengerBId })).toBe(0);
  });

  it("refuses to hold sold or blocked seats", async () => {
    const tripId = await createOpenTrip();
    await db.TripSeat.updateOne(
      { tripId, seatKey: "1A" },
      {
        $set: {
          status: "sold",
          bookingId: new db.mongoose.Types.ObjectId(),
          occupiedSegments: [
            {
              fromSeq: 0,
              toSeq: 1,
              bookingId: new db.mongoose.Types.ObjectId(),
              seatBookingId: new db.mongoose.Types.ObjectId(),
            },
          ],
        },
      },
    );
    const soldAttempt = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(soldAttempt.status).toBe(409);
    expect(soldAttempt.body.error!.code).toBe("SEAT_UNAVAILABLE");

    const blocked = await request(app)
      .patch(`/api/v1/operators/${operatorId}/trips/${tripId}/seats/1B`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked", blockReason: "crew" });
    expect(blocked.status).toBe(200);
    const blockedAttempt = await acquireViaApi(passengerAToken, tripId, ["1B"]);
    expect(blockedAttempt.status).toBe(409);
    expect(await db.SeatHold.countDocuments({ tripId })).toBe(0);
  });

  it("replays duplicate requests with the same idempotency key", async () => {
    const tripId = await createOpenTrip();
    const idempotencyKey = key();
    const first = await acquireViaApi(passengerAToken, tripId, ["1A"], idempotencyKey);
    const second = await acquireViaApi(passengerAToken, tripId, ["1A"], idempotencyKey);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data!.holdRef).toBe(first.body.data!.holdRef);
    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);

    const mismatched = await acquireViaApi(passengerAToken, tripId, ["1B"], idempotencyKey);
    expect(mismatched.status).toBe(409);
    expect(mismatched.body.error!.code).toBe("IDEMPOTENCY_MISMATCH");
    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);
  });

  it("does not replay one actor's response to another actor with the same key", async () => {
    const tripId = await createOpenTrip();
    const sharedKey = key();
    const first = await acquireViaApi(passengerAToken, tripId, ["1A"], sharedKey);
    expect(first.status).toBe(201);

    const otherActor = await acquireViaApi(passengerBToken, tripId, ["1A"], sharedKey);
    expect(otherActor.status).toBe(409);
    expect(otherActor.body.error!.code).toBe("SEAT_UNAVAILABLE");
    expect(otherActor.body.data).toBeUndefined();

    const released = await request(app)
      .delete(`/api/v1/holds/${first.body.data!.holdRef}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(released.status).toBe(200);

    const retry = await acquireViaApi(passengerBToken, tripId, ["1A"], sharedKey);
    expect(retry.status).toBe(201);
    expect(retry.body.data!.holdRef).not.toBe(first.body.data!.holdRef);
    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);
  });

  it("releases holds and emits per-hold events when the trip is cancelled", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);

    const cancelled = await request(app)
      .post(`/api/v1/operators/${operatorId}/trips/${tripId}/cancel`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ reason: "vehicle breakdown" });
    expect(cancelled.status).toBe(200);

    const hold = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(hold!.status).toBe("released");
    expect(hold!.releaseReason).toBe("trip_cancelled");

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
    expect(seat!.holdId).toBeNull();

    expect(
      await db.OutboxEvent.countDocuments({
        type: "SeatHoldReleased",
        "payload.holdRef": acquired.body.data!.holdRef,
        "payload.reason": "trip_cancelled",
      }),
    ).toBe(1);
  });
});

describe("expiry and extension", () => {
  it("lazily expires a due hold on seat-map read and allows reacquisition", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);
    await makeHoldDue(acquired.body.data!.holdRef);

    const map = await request(app).get(`/api/v1/trips/${tripId}/seatmap`);
    expect(map.status).toBe(200);
    const seat = (map.body.data.seats as Array<{ seatKey: string; state: string }>).find(
      (entry) => entry.seatKey === "1A",
    );
    expect(seat!.state).toBe("available");

    const expiredHold = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(expiredHold!.status).toBe("expired");
  });

  it("reacquires an expired seat through the acquire path", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);
    await makeHoldDue(acquired.body.data!.holdRef);

    const reacquired = await acquireViaApi(passengerBToken, tripId, ["1A"]);
    expect(reacquired.status).toBe(201);
    expect(reacquired.body.data!.holdRef).not.toBe(acquired.body.data!.holdRef);

    const previous = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(previous!.status).toBe("expired");
    await expectNoDoubleHold(tripId);
  });

  it("expires due holds exactly once when sweepers race", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    expect(acquired.status).toBe(201);
    await makeHoldDue(acquired.body.data!.holdRef);

    const results = await Promise.all([expireSeatHolds(), expireSeatHolds(), expireSeatHolds()]);
    const totalExpired = results.reduce((sum, result) => sum + result.expired, 0);
    expect(totalExpired).toBe(1);

    const hold = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();
    expect(hold!.status).toBe("expired");
    expect(
      await db.OutboxEvent.countDocuments({
        type: "SeatHoldExpired",
        "payload.holdRef": acquired.body.data!.holdRef,
      }),
    ).toBe(1);
    const seats = await db.TripSeat.find({ tripId, seatKey: { $in: ["1A", "1B"] } }).lean();
    expect(seats.every((seat) => seat.status === "available")).toBe(true);
  });

  it("grants exactly one extension and rejects a second", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);
    const before = await db.SeatHold.findOne({ holdRef: acquired.body.data!.holdRef }).lean();

    const wrongUser = await request(app)
      .post(`/api/v1/holds/${acquired.body.data!.holdRef}/extend`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(wrongUser.status).toBe(403);

    const extended = await request(app)
      .post(`/api/v1/holds/${acquired.body.data!.holdRef}/extend`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(extended.status).toBe(200);
    expect(extended.body.data.extensionsUsed).toBe(1);
    expect(new Date(extended.body.data.expiresAt).getTime()).toBeGreaterThan(
      before!.expiresAt.getTime(),
    );
    expect(new Date(extended.body.data.expiresAt).getTime()).toBeLessThanOrEqual(
      before!.createdAt.getTime() + 15 * 60_000,
    );

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.holdExpiresAt!.getTime()).toBe(new Date(extended.body.data.expiresAt).getTime());

    const secondExtend = await request(app)
      .post(`/api/v1/holds/${acquired.body.data!.holdRef}/extend`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(secondExtend.status).toBe(409);
    expect(secondExtend.body.error.code).toBe("CONFLICT_HOLD_EXTENSION_USED");
  });

  it("caps extension at fifteen minutes from hold creation", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);

    const now = Date.now();
    await db.mongoose.connection.collection("seat_holds").updateOne(
      { holdRef: acquired.body.data!.holdRef },
      {
        $set: {
          createdAt: new Date(now - 10 * 60_000),
          expiresAt: new Date(now + 5 * 60_000),
        },
      },
    );
    await db.TripSeat.updateOne(
      { tripId, seatKey: "1A" },
      { $set: { holdExpiresAt: new Date(now + 5 * 60_000) } },
    );

    const extended = await request(app)
      .post(`/api/v1/holds/${acquired.body.data!.holdRef}/extend`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(extended.status).toBe(409);
    expect(extended.body.error.code).toBe("CONFLICT_HOLD_MAX_REACHED");
  });

  it("rejects extending an expired hold", async () => {
    const tripId = await createOpenTrip();
    const acquired = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(acquired.status).toBe(201);
    await makeHoldDue(acquired.body.data!.holdRef);

    const extended = await request(app)
      .post(`/api/v1/holds/${acquired.body.data!.holdRef}/extend`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(extended.status).toBe(409);
    expect(extended.body.error.code).toBe("CONFLICT_HOLD_EXPIRED");
  });

  it("grants only one extension when extensions race", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const context = await getTripHoldContext(tripId);
    const acquired = await acquireSeatHold({
      context,
      actor: passengerActor(passengerAId),
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks,
    });

    const results = await Promise.allSettled([
      extendSeatHold(acquired.holdRef, passengerActor(passengerAId), locks),
      extendSeatHold(acquired.holdRef, passengerActor(passengerAId), locks),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const hold = await db.SeatHold.findOne({ holdRef: acquired.holdRef }).lean();
    expect(hold!.extensionsUsed).toBe(1);
  });
});

describe("limits and trip-state guards", () => {
  it("rejects holds for trips that are not open", async () => {
    const tripId = await createDraftTrip();
    const attempted = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    expect(attempted.status).toBe(409);
    expect(attempted.body.error!.code).toBe("CONFLICT_TRIP_NOT_OPEN");
  });

  it("enforces the operator maximum seats per booking", async () => {
    const tripId = await createOpenTrip();
    await db.Operator.updateOne(
      { _id: operatorId },
      { $set: { "settings.maxSeatsPerBooking": 2 } },
    );
    const attempted = await acquireViaApi(passengerAToken, tripId, ["1A", "1B", "1C"]);
    expect(attempted.status).toBe(422);
    expect(attempted.body.error!.code).toBe("VAL_SEAT_HOLD_COUNT");
    expect(await db.SeatHold.countDocuments({ tripId })).toBe(0);
  });

  it("enforces the active hold limit per user", async () => {
    const tripId = await createOpenTrip();
    expect((await acquireViaApi(passengerAToken, tripId, ["1A"])).status).toBe(201);
    expect((await acquireViaApi(passengerAToken, tripId, ["1B"])).status).toBe(201);
    expect((await acquireViaApi(passengerAToken, tripId, ["1C"])).status).toBe(201);

    const limited = await acquireViaApi(passengerAToken, tripId, ["2A"]);
    expect(limited.status).toBe(409);
    expect(limited.body.error!.code).toBe("CONFLICT_HOLD_LIMIT");

    const otherUser = await acquireViaApi(passengerBToken, tripId, ["2A"]);
    expect(otherUser.status).toBe(201);
  });

  it("rejects duplicate seat keys and out-of-range segments", async () => {
    const tripId = await createOpenTrip();
    const duplicate = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1A", "1A"] });
    expect(duplicate.status).toBe(400);

    const segment = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1A"], segment: { fromSeq: 0, toSeq: 5 } });
    expect(segment.status).toBe(422);
    expect(segment.body.error.code).toBe("VAL_SEAT_HOLD_SEGMENT");
  });
});

describe("redis advisory behaviour with injected ports", () => {
  it("keeps working when redis is degraded", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    locks.degraded = true;
    const context = await getTripHoldContext(tripId);
    const actor = passengerActor(passengerAId);

    const acquired = await acquireSeatHold({
      context,
      actor,
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks,
    });
    expect(acquired.status).toBe("active");

    const status = await getSeatHold(acquired.holdRef, actor, locks);
    expect(status.status).toBe("active");

    const released = await releaseSeatHold(acquired.holdRef, actor, locks);
    expect(released.status).toBe("released");
  });

  it("does not trust stale redis keys over mongodb", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const stale = await locks.tryAcquire({
      tenantId: operatorId,
      tripId,
      seatKeys: ["1A"],
      holdRef: "HLD-01AAAAAAAAAAAAAAAAAAAAAAAA",
      ttlMs: 60_000,
    });
    expect(stale.acquired).toBe(true);

    const context = await getTripHoldContext(tripId);
    const acquired = await acquireSeatHold({
      context,
      actor: passengerActor(passengerAId),
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks,
    });
    expect(acquired.status).toBe("active");

    const check = await locks.check({ tenantId: operatorId, tripId, seatKeys: ["1A"] });
    expect(check.degraded).toBe(false);
    expect(check.owners["1A"]).toBe("HLD-01AAAAAAAAAAAAAAAAAAAAAAAA");
  });

  it("survives a restart that loses redis keys", async () => {
    const tripId = await createOpenTrip();
    const beforeRestart = new FakeSeatHoldLocks();
    const actor = passengerActor(passengerAId);
    const acquired = await acquireSeatHold({
      context: await getTripHoldContext(tripId),
      actor,
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks: beforeRestart,
    });
    const heldBefore = await beforeRestart.check({
      tenantId: operatorId,
      tripId,
      seatKeys: ["1A"],
    });
    expect(heldBefore.owners["1A"]).toBe(acquired.holdRef);

    const afterRestart = new FakeSeatHoldLocks();
    const status = await getSeatHold(acquired.holdRef, actor, afterRestart);
    expect(status.status).toBe("active");

    await makeHoldDue(acquired.holdRef);
    const swept = await expireSeatHolds({}, afterRestart);
    expect(swept.expired).toBe(1);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  });

  it("creates one hold for concurrent duplicate service calls", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const context = await getTripHoldContext(tripId);
    const actor = passengerActor(passengerAId);
    const idempotencyKey = key();

    const results = await Promise.allSettled([
      acquireSeatHold({ context, actor, input: { seatKeys: ["1A"] }, idempotencyKey, locks }),
      acquireSeatHold({ context, actor, input: { seatKeys: ["1A"] }, idempotencyKey, locks }),
    ]);

    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<{ holdRef: string }> =>
        result.status === "fulfilled",
    );
    expect(fulfilled).toHaveLength(2);
    const refs = new Set(fulfilled.map((result) => result.value.holdRef));
    expect(refs.size).toBe(1);
    await expectNoDoubleHold(tripId);
  });

  it("allows exactly one winner among twenty concurrent service acquires", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const context = await getTripHoldContext(tripId);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        acquireSeatHold({
          context,
          actor: passengerActor(objectId()),
          input: { seatKeys: ["1A"] },
          idempotencyKey: key(),
          locks,
        }),
      ),
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    expect(await db.SeatHold.countDocuments({ tripId, status: "active" })).toBe(1);
    await expectNoDoubleHold(tripId);
  });

  it("expires a due hold instead of extending it when extension races the sweeper", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const actor = passengerActor(passengerAId);
    const acquired = await acquireSeatHold({
      context: await getTripHoldContext(tripId),
      actor,
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks,
    });
    await makeHoldDue(acquired.holdRef);

    const results = await Promise.allSettled([
      extendSeatHold(acquired.holdRef, actor, locks),
      expireSeatHolds({}, locks),
    ]);
    expect(results[0]!.status).toBe("rejected");

    const hold = await db.SeatHold.findOne({ holdRef: acquired.holdRef }).lean();
    expect(hold!.status).toBe("expired");
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  });

  it("lists only active unexpired holds at service level", async () => {
    const tripId = await createOpenTrip();
    const locks = new FakeSeatHoldLocks();
    const actor = passengerActor(passengerAId);
    const acquired = await acquireSeatHold({
      context: await getTripHoldContext(tripId),
      actor,
      input: { seatKeys: ["1A"] },
      idempotencyKey: key(),
      locks,
    });
    await makeHoldDue(acquired.holdRef);
    const mine = await listMySeatHolds(actor, {}, locks);
    expect(mine).toHaveLength(0);
    const hold = await db.SeatHold.findOne({ holdRef: acquired.holdRef }).lean();
    expect(hold!.status).toBe("expired");
  });
});

describe("redis port degradation with a dead server", () => {
  it("reports degraded instead of throwing when redis is unreachable", async () => {
    const client = createRedisClient("redis://127.0.0.1:6399/0", {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 200,
    });
    const locks = createSeatHoldLockPort(client);
    const acquired = await locks.tryAcquire({
      tenantId: operatorId,
      tripId: objectId(),
      seatKeys: ["1A"],
      holdRef: "HLD-01AAAAAAAAAAAAAAAAAAAAAAAA",
      ttlMs: 1000,
    });
    expect(acquired.degraded).toBe(true);
    const released = await locks.release({
      tenantId: operatorId,
      tripId: objectId(),
      seatKeys: ["1A"],
      holdRef: "HLD-01AAAAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(released.degraded).toBe(true);
    client.disconnect();
  });
});

const runRedis = process.env.RUN_REDIS_TESTS === "1";

describe.skipIf(!runRedis)("redis lua port against a real server", () => {
  it("acquires each seat for exactly one concurrent caller", async () => {
    const client = createRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379/0");
    await client.ping();
    const locks = createSeatHoldLockPort(client);
    const tripId = objectId();
    const tenantId = objectId();
    const refs = Array.from(
      { length: 10 },
      (_, index) => `HLD-RACE${String(index).padStart(22, "0")}`,
    );

    const results = await Promise.all(
      refs.map((holdRef) =>
        locks.tryAcquire({ tenantId, tripId, seatKeys: ["1A", "1B"], holdRef, ttlMs: 30_000 }),
      ),
    );
    const winners = results.filter((result) => result.acquired);
    expect(winners).toHaveLength(1);

    const winnerIndex = results.findIndex((result) => result.acquired);
    const wrongRelease = await locks.release({
      tenantId,
      tripId,
      seatKeys: ["1A"],
      holdRef: refs[(winnerIndex + 1) % refs.length]!,
    });
    expect(wrongRelease.released).toBe(0);

    const ownerRelease = await locks.release({
      tenantId,
      tripId,
      seatKeys: ["1A", "1B"],
      holdRef: refs[winnerIndex]!,
    });
    expect(ownerRelease.released).toBe(2);

    await client.quit();
  }, 30_000);

  it("reacquires a seat after the redis TTL expires", async () => {
    const client = createRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379/0");
    await client.ping();
    const locks = createSeatHoldLockPort(client);
    const tripId = objectId();
    const tenantId = objectId();

    const first = await locks.tryAcquire({
      tenantId,
      tripId,
      seatKeys: ["1A"],
      holdRef: "HLD-01AAAAAAAAAAAAAAAAAAAAAAAA",
      ttlMs: 120,
    });
    expect(first.acquired).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await locks.tryAcquire({
      tenantId,
      tripId,
      seatKeys: ["1A"],
      holdRef: "HLD-01BBBBBBBBBBBBBBBBBBBBBBBB",
      ttlMs: 30_000,
    });
    expect(second.acquired).toBe(true);
    await client.quit();
  }, 30_000);
});

describe("mongodb unavailable", () => {
  it("fails the hold without creating one when mongodb is unreachable", async () => {
    const tripId = await createOpenTrip();
    const context = await getTripHoldContext(tripId);
    const locks = new FakeSeatHoldLocks();
    const uri = process.env.MONGODB_URI!;

    await db.disconnectDatabase();
    try {
      await expect(
        acquireSeatHold({
          context,
          actor: passengerActor(passengerAId),
          input: { seatKeys: ["1A"] },
          idempotencyKey: key(),
          locks,
        }),
      ).rejects.toThrow();
    } finally {
      await db.connectDatabase(uri);
    }

    expect(await db.SeatHold.countDocuments({ tripId })).toBe(0);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  }, 60_000);
});
