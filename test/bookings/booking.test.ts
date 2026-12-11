import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  expirePendingBookings,
  expireSeatHolds,
  extendSeatHold,
  getTripHoldContext,
  hashPassword,
  type BookingActor,
} from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryReplSet;
let db: DbModule;
let app: Express;

let operatorId: string;
let routeId: string;
let busId: string;
let originId: string;
let destinationId: string;
let ownerToken: string;
let counterToken: string;
let counterUserId: string;
let passengerAToken: string;
let passengerBToken: string;
let passengerAId: string;

const PASSWORD = "StrongPassword123";
const SEAT_KEYS = ["1A", "1B", "1C", "2A", "2B", "2C"];
const PER_SEAT_FARE_POISHA = 120_000;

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

interface BookingResponse {
  status: number;
  body: {
    data?: { booking: BookingData };
    error?: { code: string; details?: unknown };
  };
}

interface BookingData {
  bookingRef: string;
  tripId: string;
  channel: string;
  passengerId: string | null;
  createdByUserId: string | null;
  contact: { mobile: string; email: string | null };
  seatCount: number;
  seatKeys: string[];
  passengers: Array<{ seatKey: string; name: string | null; farePoisha: number }>;
  segment: {
    fromSeq: number;
    toSeq: number;
    boardingLocationId: string;
    droppingLocationId: string;
  };
  pricing: {
    currency: string;
    baseFarePoisha: number;
    convenienceFeePoisha: number;
    discountPoisha: number;
    totalPoisha: number;
    perSeatFarePoisha: number;
  };
  status: string;
  paymentStatus: string;
  holdRef: string | null;
  expiresAt: string | null;
  cancelReason: string | null;
}

function passengersFor(seatKeys: string[]) {
  return seatKeys.map((seatKey) => ({
    seatKey,
    name: `Passenger ${seatKey}`,
    gender: "male" as const,
  }));
}

async function acquireViaApi(
  token: string,
  tripId: string,
  seatKeys: string[],
): Promise<{ status: number; holdRef: string }> {
  const response = await request(app)
    .post(`/api/v1/trips/${tripId}/holds`)
    .set(auth(token))
    .set("Idempotency-Key", key())
    .send({ seatKeys });
  expect(response.status).toBe(201);
  return { status: response.status, holdRef: response.body.data.holdRef as string };
}

function createViaApi(
  token: string,
  tripId: string,
  holdRef: string,
  seatKeys: string[],
  idempotencyKey: string = key(),
  overrides: Record<string, unknown> = {},
): Promise<BookingResponse> {
  return request(app)
    .post("/api/v1/bookings")
    .set(auth(token))
    .set("Idempotency-Key", idempotencyKey)
    .send({
      holdRef,
      tripId,
      contact: { mobile: "+8801711000001" },
      passengers: passengersFor(seatKeys),
      boardingLocationId: originId,
      droppingLocationId: destinationId,
      ...overrides,
    }) as Promise<BookingResponse>;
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

async function makeBookingDue(bookingRef: string): Promise<void> {
  const past = new Date(Date.now() - 60_000);
  const booking = await db.Booking.findOne({ bookingRef }).lean();
  expect(booking).toBeTruthy();
  await makeHoldDue(booking!.holdRef!);
  await db.Booking.updateOne({ _id: booking!._id }, { $set: { expiresAt: past } });
}

function passengerActor(id: string): BookingActor {
  return {
    id,
    type: "passenger",
    roleKeys: ["passenger"],
    tenantId: null,
    branchId: null,
    sessionId: objectId(),
    capabilities: ["booking:own"],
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
    db.Booking.deleteMany({}),
    db.BookingSeat.deleteMany({}),
    db.SegmentFare.deleteMany({}),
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
    registrationNo: "DHAKA-BKG-1",
    make: "Hino",
    model: "AK",
    busType: "ac",
    layoutVersionId: layoutVersion!._id,
  });
  busId = bus._id.toString();

  originId = objectId();
  destinationId = objectId();
  const route = await db.Route.create({
    tenantId: operatorId,
    name: "Dhaka - Chattogram",
    originLocationId: originId,
    destinationLocationId: destinationId,
    durationMin: 120,
    stops: [
      { seq: 0, locationId: originId, offsetMin: 0, canBoard: true, canDrop: false },
      { seq: 1, locationId: destinationId, offsetMin: 120, canBoard: false, canDrop: true },
    ],
  });
  routeId = route._id.toString();

  await db.SegmentFare.create({
    tenantId: operatorId,
    routeId,
    fromStopSeq: 0,
    toStopSeq: 1,
    busType: "ac",
    baseFarePoisha: PER_SEAT_FARE_POISHA,
    effectiveFrom: new Date(Date.now() - 60_000),
    effectiveTo: null,
  });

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
  passengerAToken = passengerA.token;
  passengerBToken = passengerB.token;
  passengerAId = passengerA.id;
}, 120_000);

describe("booking creation from holds", () => {
  it("creates a single-seat locked booking with server-calculated fare and keeps the seat held", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);

    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    expect(created.status).toBe(201);
    const booking = created.body.data!.booking;
    expect(booking.bookingRef).toMatch(/^BKG-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(booking.status).toBe("locked");
    expect(booking.paymentStatus).toBe("unpaid");
    expect(booking.pricing.baseFarePoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(booking.pricing.totalPoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(booking.pricing.perSeatFarePoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(booking.seatKeys).toEqual(["1A"]);
    expect(booking.segment.fromSeq).toBe(0);
    expect(booking.segment.toSeq).toBe(1);

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("held");
    const hold = await db.SeatHold.findOne({ holdRef }).lean();
    expect(seat!.holdId!.toString()).toBe(hold!._id.toString());
    expect(hold!.status).toBe("active");

    const bookingSeats = await db.BookingSeat.find({ tripId, status: "active" }).lean();
    expect(bookingSeats).toHaveLength(1);
    expect(bookingSeats[0]!.farePoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(bookingSeats[0]!.passengerName).toBe("Passenger 1A");
  });

  it("creates a multi-seat booking atomically", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B", "1C"]);

    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1C", "1A", "1B"]);
    expect(created.status).toBe(201);
    expect(created.body.data!.booking.pricing.totalPoisha).toBe(PER_SEAT_FARE_POISHA * 3);
    expect(created.body.data!.booking.seatCount).toBe(3);
    expect(await db.BookingSeat.countDocuments({ tripId, status: "active" })).toBe(3);
    expect(await db.TripSeat.countDocuments({ tripId, status: "held" })).toBe(3);
  });

  it("rejects missing, expired and foreign holds without creating a booking", async () => {
    const tripId = await createOpenTrip();

    const missing = await createViaApi(passengerAToken, tripId, "HLD-01AAAAAAAAAAAAAAAAAAAAAAAA", [
      "1A",
    ]);
    expect(missing.status).toBe(404);
    expect(missing.body.error!.code).toBe("NF_HOLD");

    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const foreign = await createViaApi(passengerBToken, tripId, holdRef, ["1A"]);
    expect(foreign.status).toBe(403);
    expect(await db.Booking.countDocuments({})).toBe(0);

    await makeHoldDue(holdRef);
    const expired = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    expect(expired.status).toBe(409);
    expect(expired.body.error!.code).toBe("CONFLICT_HOLD_EXPIRED");
    expect(await db.Booking.countDocuments({})).toBe(0);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  });

  it("validates passengers, points and rejects client-supplied pricing", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);

    const partial = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    expect(partial.status).toBe(422);
    expect(partial.body.error!.code).toBe("VAL_BOOKING_PASSENGERS");

    const reversedPoints = await createViaApi(
      passengerAToken,
      tripId,
      holdRef,
      ["1A", "1B"],
      key(),
      {
        boardingLocationId: destinationId,
        droppingLocationId: originId,
      },
    );
    expect(reversedPoints.status).toBe(422);
    expect(reversedPoints.body.error!.code).toBe("VAL_BOOKING_BOARDING");

    const unknownPoint = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"], key(), {
      boardingLocationId: objectId(),
    });
    expect(unknownPoint.status).toBe(422);
    expect(unknownPoint.body.error!.code).toBe("VAL_BOOKING_BOARDING");

    const priced = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"], key(), {
      pricing: { totalPoisha: 1 },
    });
    expect(priced.status).toBe(400);

    expect(await db.Booking.countDocuments({})).toBe(0);
    expect(await db.TripSeat.countDocuments({ tripId, status: "held" })).toBe(2);
  });

  it("fails without a configured fare and leaves the hold untouched", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    await db.SegmentFare.deleteMany({});

    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    expect(created.status).toBe(409);
    expect(created.body.error!.code).toBe("CONFLICT_FARE_NOT_CONFIGURED");
    expect(await db.Booking.countDocuments({})).toBe(0);
    expect((await db.SeatHold.findOne({ holdRef }).lean())!.status).toBe("active");
  });

  it("prevents partial bookings when a held seat no longer matches the hold", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const hold = await db.SeatHold.findOne({ holdRef }).lean();
    await db.TripSeat.updateOne(
      { tripId, seatKey: "1B" },
      { $set: { status: "available", holdId: null, holdExpiresAt: null } },
    );
    const before = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();

    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"]);
    expect(created.status).toBe(409);
    expect(created.body.error!.code).toBe("CONFLICT_HOLD_SEAT_MISMATCH");
    expect(await db.Booking.countDocuments({})).toBe(0);
    expect(await db.BookingSeat.countDocuments({})).toBe(0);
    const after = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(after!.status).toBe("held");
    expect(after!.holdId!.toString()).toBe(hold!._id.toString());
    expect(after!.version).toBe(before!.version);
  });

  it("allows counter staff to create a counter booking from their own hold", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(counterToken, tripId, ["2A"]);

    const created = await createViaApi(counterToken, tripId, holdRef, ["2A"]);
    expect(created.status).toBe(201);
    expect(created.body.data!.booking.channel).toBe("counter");
    expect(created.body.data!.booking.passengerId).toBeNull();
    expect(created.body.data!.booking.createdByUserId).toBe(counterUserId);

    const ownerView = await request(app)
      .get(`/api/v1/bookings/${created.body.data!.booking.bookingRef}`)
      .set(auth(ownerToken));
    expect(ownerView.status).toBe(200);
  });
});

describe("idempotency and concurrency", () => {
  it("replays the same HTTP request without duplicating the booking", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const idemKey = key();

    const first = await createViaApi(passengerAToken, tripId, holdRef, ["1A"], idemKey);
    const second = await createViaApi(passengerAToken, tripId, holdRef, ["1A"], idemKey);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data!.booking.bookingRef).toBe(first.body.data!.booking.bookingRef);
    expect(await db.Booking.countDocuments({ tripId })).toBe(1);
    expect(await db.BookingSeat.countDocuments({ tripId })).toBe(1);
  });

  it("serialises concurrent HTTP duplicates with the same key", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const idemKey = key();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        createViaApi(passengerAToken, tripId, holdRef, ["1A"], idemKey),
      ),
    );
    for (const result of results) {
      expect([201, 409]).toContain(result.status);
      if (result.status === 409) {
        expect(result.body.error!.code).toBe("IDEMPOTENCY_IN_PROGRESS");
      }
    }
    expect(await db.Booking.countDocuments({ tripId })).toBe(1);

    const retry = await createViaApi(passengerAToken, tripId, holdRef, ["1A"], idemKey);
    expect(retry.status).toBe(201);
    expect(await db.Booking.countDocuments({ tripId })).toBe(1);
  });

  it("rejects idempotency key reuse with a different request at service level", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const actor = passengerActor(passengerAId);
    const input = {
      holdRef,
      tripId,
      contact: { mobile: "+8801711000001" },
      passengers: passengersFor(["1A"]),
      boardingLocationId: originId,
      droppingLocationId: destinationId,
    };

    await createBooking({ actor, input, idempotencyKey: "svc-key-1" }).catch(() => null);
    const created = await createBooking({
      actor,
      input: { ...input, passengers: passengersFor(["1A", "1B"]) },
      idempotencyKey: "svc-key-2",
    });
    expect(created.status).toBe("locked");

    await expect(
      createBooking({
        actor,
        input: { ...input, passengers: passengersFor(["1A", "1B"]) },
        idempotencyKey: "svc-key-2",
      }),
    ).resolves.toMatchObject({ bookingRef: created.bookingRef });

    await expect(
      createBooking({ actor, input, idempotencyKey: "svc-key-2" }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_MISMATCH" });
    expect(await db.Booking.countDocuments({ tripId })).toBe(1);
  });

  it("creates exactly one booking under concurrent attempts on the same hold", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const actor = passengerActor(passengerAId);
    const input = {
      holdRef,
      tripId,
      contact: { mobile: "+8801711000001" },
      passengers: passengersFor(["1A", "1B"]),
      boardingLocationId: originId,
      droppingLocationId: destinationId,
    };

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        createBooking({ actor, input, idempotencyKey: `race-${index}` }),
      ),
    );
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<{ bookingRef: string }> =>
        result.status === "fulfilled",
    );
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(new Set(fulfilled.map((result) => result.value.bookingRef)).size).toBe(1);
    expect(await db.Booking.countDocuments({ tripId })).toBe(1);
    expect(await db.BookingSeat.countDocuments({ tripId, status: "active" })).toBe(2);
  });
});

describe("reads, history and authorization", () => {
  it("enforces ownership on detail reads and authenticates", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    const bookingRef = created.body.data!.booking.bookingRef;

    const own = await request(app).get(`/api/v1/bookings/${bookingRef}`).set(auth(passengerAToken));
    expect(own.status).toBe(200);
    expect(own.body.data.booking.bookingRef).toBe(bookingRef);

    const foreign = await request(app)
      .get(`/api/v1/bookings/${bookingRef}`)
      .set(auth(passengerBToken));
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe("NF_BOOKING");

    const anonymous = await request(app).get(`/api/v1/bookings/${bookingRef}`);
    expect(anonymous.status).toBe(401);

    const missing = await request(app)
      .get("/api/v1/bookings/BKG-01AAAAAAAAAAAAAAAAAAAAAAAA")
      .set(auth(passengerAToken));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("NF_BOOKING");
  });

  it("lists passenger history filtered by status", async () => {
    const tripId = await createOpenTrip();
    const first = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const second = await acquireViaApi(passengerAToken, tripId, ["1B"]);
    const cancelled = await createViaApi(passengerAToken, tripId, first.holdRef, ["1A"]);
    const locked = await createViaApi(passengerAToken, tripId, second.holdRef, ["1B"]);

    const cancelResponse = await request(app)
      .post(`/api/v1/bookings/${cancelled.body.data!.booking.bookingRef}/cancel`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ reason: "change_of_plan" });
    expect(cancelResponse.status).toBe(200);

    const cancelledList = await request(app)
      .get("/api/v1/bookings?status=cancelled")
      .set(auth(passengerAToken));
    expect(cancelledList.status).toBe(200);
    expect(cancelledList.body.data.bookings).toHaveLength(1);
    expect(cancelledList.body.data.bookings[0].bookingRef).toBe(
      cancelled.body.data!.booking.bookingRef,
    );

    const lockedList = await request(app)
      .get("/api/v1/bookings?status=locked")
      .set(auth(passengerAToken));
    expect(lockedList.body.data.bookings).toHaveLength(1);
    expect(lockedList.body.data.bookings[0].bookingRef).toBe(locked.body.data!.booking.bookingRef);

    const foreignList = await request(app).get("/api/v1/bookings").set(auth(passengerBToken));
    expect(foreignList.body.data.bookings).toHaveLength(0);
  });

  it("supports the operator booking list and isolates other tenants", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);

    const operatorList = await request(app)
      .get(`/api/v1/bookings?operatorId=${operatorId}`)
      .set(auth(ownerToken));
    expect(operatorList.status).toBe(200);
    expect(operatorList.body.data.bookings).toHaveLength(1);
    expect(operatorList.body.data.bookings[0].bookingRef).toBe(
      created.body.data!.booking.bookingRef,
    );

    const noOperator = await request(app).get("/api/v1/bookings").set(auth(ownerToken));
    expect(noOperator.status).toBe(422);

    const otherOperator = await db.Operator.create({
      slug: "operator-b",
      name: { bn: "অপারেটর বি", en: "Operator B" },
      status: "active",
    });
    const otherOwner = await db.User.create({
      tenantId: otherOperator._id,
      kind: "staff",
      email: "owner-b@example.com",
      mobile: null,
      passwordHash: await hashPassword(PASSWORD),
      roleKeys: ["owner"],
      status: "active",
      primaryOwner: true,
      branchId: null,
    });
    const otherToken = await loginStaff(otherOwner.email);

    const crossTenantDetail = await request(app)
      .get(`/api/v1/bookings/${created.body.data!.booking.bookingRef}`)
      .set(auth(otherToken));
    expect(crossTenantDetail.status).toBe(404);

    const crossTenantList = await request(app)
      .get(`/api/v1/bookings?operatorId=${operatorId}`)
      .set(auth(otherToken));
    expect(crossTenantList.status).toBe(404);
  });

  it("masks passenger contact details for platform support readers", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    const bookingRef = created.body.data!.booking.bookingRef;

    await db.User.create({
      tenantId: null,
      kind: "platform",
      email: "support@example.com",
      mobile: null,
      passwordHash: await hashPassword(PASSWORD),
      roleKeys: ["support"],
      status: "active",
      primaryOwner: false,
      branchId: null,
    });
    const supportToken = await loginStaff("support@example.com");

    const masked = await request(app).get(`/api/v1/bookings/${bookingRef}`).set(auth(supportToken));
    expect(masked.status).toBe(200);
    expect(masked.body.data.booking.contact.mobile).not.toBe("+8801711000001");
    expect(masked.body.data.booking.contact.mobile).toContain("*****");
    expect(masked.body.data.booking.passengers[0].mobile).toContain("*****");
    expect(masked.body.data.booking.cancellationPolicySnapshot).toEqual({ tiers: [] });

    const ownerView = await request(app)
      .get(`/api/v1/bookings/${bookingRef}`)
      .set(auth(ownerToken));
    expect(ownerView.body.data.booking.contact.mobile).toBe("+8801711000001");
  });

  it("isolates counter bookings by branch for branch-scoped staff", async () => {
    const tripId = await createOpenTrip();
    const counterHold = await acquireViaApi(counterToken, tripId, ["2A"]);
    const counterBooking = await createViaApi(counterToken, tripId, counterHold.holdRef, ["2A"]);
    expect(counterBooking.status).toBe(201);

    const passengerHold = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const passengerBooking = await createViaApi(passengerAToken, tripId, passengerHold.holdRef, [
      "1A",
    ]);
    expect(passengerBooking.status).toBe(201);

    await db.User.create({
      tenantId: operatorId,
      kind: "staff",
      email: "counter-b@example.com",
      mobile: null,
      passwordHash: await hashPassword(PASSWORD),
      roleKeys: ["counter_staff"],
      status: "active",
      primaryOwner: false,
      branchId: objectId(),
    });
    const otherBranchToken = await loginStaff("counter-b@example.com");

    const crossBranchDetail = await request(app)
      .get(`/api/v1/bookings/${counterBooking.body.data!.booking.bookingRef}`)
      .set(auth(otherBranchToken));
    expect(crossBranchDetail.status).toBe(404);

    const otherBranchList = await request(app)
      .get(`/api/v1/bookings?operatorId=${operatorId}`)
      .set(auth(otherBranchToken));
    expect(otherBranchList.status).toBe(200);
    const refs = otherBranchList.body.data.bookings.map(
      (booking: { bookingRef: string }) => booking.bookingRef,
    );
    expect(refs).toContain(passengerBooking.body.data!.booking.bookingRef);
    expect(refs).not.toContain(counterBooking.body.data!.booking.bookingRef);
  });
});

describe("passenger updates, cancellation and expiry", () => {
  it("updates passenger details only while locked and only for owned seats", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"]);
    const bookingRef = created.body.data!.booking.bookingRef;

    const updated = await request(app)
      .patch(`/api/v1/bookings/${bookingRef}/passengers`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({
        passengers: [{ seatKey: "1A", name: "Rahim Uddin", gender: "male", age: 34 }],
      });
    expect(updated.status).toBe(200);
    const seatA = updated.body.data.booking.passengers.find(
      (passenger: { seatKey: string }) => passenger.seatKey === "1A",
    );
    expect(seatA.name).toBe("Rahim Uddin");

    const foreign = await request(app)
      .patch(`/api/v1/bookings/${bookingRef}/passengers`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({ passengers: [{ seatKey: "1A", name: "X", gender: "male" }] });
    expect(foreign.status).toBe(404);

    const unknownSeat = await request(app)
      .patch(`/api/v1/bookings/${bookingRef}/passengers`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ passengers: [{ seatKey: "2A", name: "X", gender: "male" }] });
    expect(unknownSeat.status).toBe(422);
  });

  it("cancels an unpaid locked booking, releases seats and is idempotent", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"]);
    const bookingRef = created.body.data!.booking.bookingRef;

    const cancelled = await request(app)
      .post(`/api/v1/bookings/${bookingRef}/cancel`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ reason: "change_of_plan" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.booking.status).toBe("cancelled");
    expect(cancelled.body.data.booking.paymentStatus).toBe("unpaid");
    expect(cancelled.body.data.booking.cancelReason).toBe("change_of_plan");

    expect(await db.TripSeat.countDocuments({ tripId, status: "available" })).toBe(6);
    expect((await db.SeatHold.findOne({ holdRef }).lean())!.status).toBe("released");
    expect(await db.BookingSeat.countDocuments({ tripId, status: "cancelled" })).toBe(2);

    const again = await request(app)
      .post(`/api/v1/bookings/${bookingRef}/cancel`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ reason: "change_of_plan" });
    expect(again.status).toBe(200);
    expect(again.body.data.booking.status).toBe("cancelled");

    const patchAfterCancel = await request(app)
      .patch(`/api/v1/bookings/${bookingRef}/passengers`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ passengers: [{ seatKey: "1A", name: "Late", gender: "male" }] });
    expect(patchAfterCancel.status).toBe(409);
    expect(patchAfterCancel.body.error.code).toBe("CONFLICT_BOOKING_STATE");
  });

  it("resolves concurrent cancels to a single cancelled booking", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A", "1B"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A", "1B"]);
    const bookingRef = created.body.data!.booking.bookingRef;
    const actor = passengerActor(passengerAId);

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => cancelBooking(bookingRef, actor, {})),
    );
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(5);
    for (const result of fulfilled) {
      if (result.status === "fulfilled") {
        expect(result.value.status).toBe("cancelled");
      }
    }
    expect(await db.Booking.countDocuments({ tripId, status: "cancelled" })).toBe(1);
    expect(await db.TripSeat.countDocuments({ tripId, status: "available" })).toBe(6);
  });

  it("lazily expires a due booking on read and releases its seats", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    const bookingRef = created.body.data!.booking.bookingRef;
    await makeBookingDue(bookingRef);

    const view = await request(app)
      .get(`/api/v1/bookings/${bookingRef}`)
      .set(auth(passengerAToken));
    expect(view.status).toBe(200);
    expect(view.body.data.booking.status).toBe("expired");
    expect((await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean())!.status).toBe("available");
    expect((await db.SeatHold.findOne({ holdRef }).lean())!.status).toBe("expired");
    expect(await db.BookingSeat.countDocuments({ tripId, status: "cancelled" })).toBe(1);

    const cancelExpired = await request(app)
      .post(`/api/v1/bookings/${bookingRef}/cancel`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(cancelExpired.status).toBe(409);
  });

  it("expires linked bookings when the hold sweeper expires the hold", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    await makeHoldDue(holdRef);

    const swept = await expireSeatHolds({});
    expect(swept.expired).toBe(1);

    const booking = await db.Booking.findOne({
      bookingRef: created.body.data!.booking.bookingRef,
    }).lean();
    expect(booking!.status).toBe("expired");
    expect((await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean())!.status).toBe("available");
  });

  it("sweeps multiple due pending bookings", async () => {
    const tripId = await createOpenTrip();
    const first = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const second = await acquireViaApi(passengerBToken, tripId, ["1B"]);
    const firstBooking = await createViaApi(passengerAToken, tripId, first.holdRef, ["1A"]);
    const secondBooking = await createViaApi(passengerBToken, tripId, second.holdRef, ["1B"]);
    await makeBookingDue(firstBooking.body.data!.booking.bookingRef);
    await makeBookingDue(secondBooking.body.data!.booking.bookingRef);

    const result = await expirePendingBookings({});
    expect(result.expired).toBe(2);
    expect(await db.Booking.countDocuments({ tripId, status: "expired" })).toBe(2);
    expect(await db.TripSeat.countDocuments({ tripId, status: "available" })).toBe(6);
  });

  it("syncs booking expiry when the hold is extended", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);
    const before = new Date(created.body.data!.booking.expiresAt as string);

    const context = await getTripHoldContext(tripId);
    expect(context.tripId).toBe(tripId);
    const actor = passengerActor(passengerAId);
    const holdActor = {
      id: actor.id,
      type: actor.type,
      roleKeys: actor.roleKeys,
      tenantId: actor.tenantId,
      branchId: actor.branchId,
      sessionId: actor.sessionId,
    };
    const extended = await extendSeatHold(holdRef, holdActor);
    expect(new Date(extended.expiresAt).getTime()).toBeGreaterThan(before.getTime());

    const booking = await db.Booking.findOne({
      bookingRef: created.body.data!.booking.bookingRef,
    }).lean();
    expect(booking!.expiresAt!.getTime()).toBe(new Date(extended.expiresAt).getTime());
  });

  it("cancels the linked booking when the hold is released", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);

    const released = await request(app)
      .delete(`/api/v1/holds/${holdRef}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(released.status).toBe(200);

    const booking = await db.Booking.findOne({
      bookingRef: created.body.data!.booking.bookingRef,
    }).lean();
    expect(booking!.status).toBe("cancelled");
    expect(booking!.cancelReason).toBe("hold_released");
    expect((await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean())!.status).toBe("available");
  });

  it("expires linked bookings when the trip is cancelled", async () => {
    const tripId = await createOpenTrip();
    const { holdRef } = await acquireViaApi(passengerAToken, tripId, ["1A"]);
    const created = await createViaApi(passengerAToken, tripId, holdRef, ["1A"]);

    const cancelledTrip = await request(app)
      .post(`/api/v1/operators/${operatorId}/trips/${tripId}/cancel`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ reason: "vehicle breakdown" });
    expect(cancelledTrip.status).toBe(200);
    expect(holdRef).toMatch(/^HLD-/);

    const booking = await db.Booking.findOne({
      bookingRef: created.body.data!.booking.bookingRef,
    }).lean();
    expect(booking!.status).toBe("expired");
    expect(booking!.cancelReason).toBe("trip_cancelled");
    expect(booking!.paymentStatus).toBe("unpaid");
    expect(await db.BookingSeat.countDocuments({ tripId, status: "cancelled" })).toBe(1);
  });
});
