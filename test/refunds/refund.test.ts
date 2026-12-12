import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  expireSeatHolds,
  hashPassword,
  mockGatewayAdapter,
  reconcileRefunds,
  resetMockGateway,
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
let branchId: string;
let ownerToken: string;
let branchManagerToken: string;
let counterToken: string;
let passengerAToken: string;
let passengerBToken: string;

const PASSWORD = "StrongPassword123";
const SEAT_KEYS = ["1A", "1B", "1C", "2A", "2B", "2C"];
const PER_SEAT_FARE_POISHA = 120_000;
const HOUR_MS = 60 * 60 * 1000;

function key(): string {
  return randomUUID();
}
function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}
function objectId(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

async function loginStaff(identifier: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/staff/login")
    .send({ identifier, password: PASSWORD });
  expect(response.status).toBe(200);
  return response.body.data.accessToken as string;
}

async function loginPassenger(mobile: string): Promise<string> {
  const requested = await request(app).post("/api/v1/auth/passenger/otp/request").send({ mobile });
  expect(requested.status).toBe(200);
  const event = await db.OutboxEvent.findOne({
    type: "PassengerOtpRequested",
    "payload.mobile": mobile,
  })
    .sort({ createdAt: -1 })
    .lean()
    .exec();
  const code = (event!.payload as { code: string }).code;
  const verified = await request(app)
    .post("/api/v1/auth/passenger/otp/verify")
    .send({ mobile, code });
  expect(verified.status).toBe(200);
  return verified.body.data.accessToken as string;
}

async function createOpenTrip(departureOffsetMs = 72 * HOUR_MS): Promise<string> {
  const created = await request(app)
    .post(`/api/v1/operators/${operatorId}/trips`)
    .set(auth(ownerToken))
    .set("Idempotency-Key", key())
    .send({
      routeId,
      busId,
      departureAt: new Date(Date.now() + departureOffsetMs).toISOString(),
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

async function makeBooking(token: string, tripId: string, seatKeys: string[]) {
  const hold = await request(app)
    .post(`/api/v1/trips/${tripId}/holds`)
    .set(auth(token))
    .set("Idempotency-Key", key())
    .send({ seatKeys });
  expect(hold.status).toBe(201);
  const created = await request(app)
    .post("/api/v1/bookings")
    .set(auth(token))
    .set("Idempotency-Key", key())
    .send({
      holdRef: hold.body.data.holdRef,
      tripId,
      contact: { mobile: "+8801711000001" },
      passengers: seatKeys.map((seatKey) => ({
        seatKey,
        name: `Passenger ${seatKey}`,
        gender: "male" as const,
      })),
      boardingLocationId: originId,
      droppingLocationId: destinationId,
    });
  expect(created.status).toBe(201);
  return created.body.data.booking as {
    bookingRef: string;
    holdRef: string | null;
    pricing: { totalPoisha: number };
  };
}

function payViaApi(token: string, bookingRef: string) {
  return request(app)
    .post(`/api/v1/bookings/${bookingRef}/pay`)
    .set(auth(token))
    .set("Idempotency-Key", key())
    .send({ gateway: "mock" });
}

async function paymentByBooking(bookingRef: string) {
  return db.Payment.findOne({ bookingRef }).sort({ createdAt: -1 }).lean();
}

async function setMockOutcome(
  bookingRef: string,
  outcome: Parameters<typeof mockGatewayAdapter.setOutcomeFor>[1],
) {
  const payment = await paymentByBooking(bookingRef);
  expect(payment).toBeTruthy();
  mockGatewayAdapter.setOutcomeFor(payment!.merchantTxnId, outcome);
  return payment!;
}

async function makeConfirmedBooking(token: string, tripId: string, seatKeys: string[]) {
  const booking = await makeBooking(token, tripId, seatKeys);
  const paid = await payViaApi(token, booking.bookingRef);
  expect(paid.status).toBe(200);
  await setMockOutcome(booking.bookingRef, { status: "success" });
  const status = await request(app)
    .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
    .set(auth(token));
  expect(status.status).toBe(200);
  expect(status.body.data.payment.bookingStatus).toBe("confirmed");
  return booking;
}

async function seedPolicy(
  bookingRef: string,
  tiers: Array<{ hoursBefore: number; deductionBps: number }>,
) {
  await db.Booking.updateOne({ bookingRef }, { $set: { cancellationPolicySnapshot: { tiers } } });
}

function cancelViaApi(
  token: string,
  bookingRef: string,
  body: Record<string, unknown> = {},
  idempotencyKey: string = key(),
) {
  return request(app)
    .post(`/api/v1/bookings/${bookingRef}/cancel`)
    .set(auth(token))
    .set("Idempotency-Key", idempotencyKey)
    .send(body);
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
  process.env.PAYMENT_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.PAYMENT_ENABLED_GATEWAYS = "mock";

  db = await import("@btp/db");
  await db.connectDatabase(process.env.MONGODB_URI!);
  await Promise.all([
    db.Payment.createIndexes(),
    db.PaymentAttempt.createIndexes(),
    db.GatewayCallback.createIndexes(),
    db.Refund.createIndexes(),
  ]);
  const { createApp } = await import("../../src/app.js");
  app = createApp();
}, 180_000);

afterAll(async () => {
  await db.disconnectDatabase();
  await mongo.stop();
});

beforeEach(async () => {
  resetMockGateway();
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
    db.Payment.deleteMany({}),
    db.PaymentAttempt.deleteMany({}),
    db.GatewayCallback.deleteMany({}),
    db.Refund.deleteMany({}),
    db.OutboxEvent.deleteMany({}),
    db.IdempotencyRecord.deleteMany({}),
  ]);

  const operator = await db.Operator.create({
    slug: "operator-a",
    name: { bn: "অপারেটর এ", en: "Operator A" },
    status: "active",
  });
  operatorId = operator._id.toString();
  branchId = objectId();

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
    registrationNo: "DHAKA-RFD-1",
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

  const passwordHash = await hashPassword(PASSWORD);
  const owner = await db.User.create({
    tenantId: operatorId,
    kind: "staff",
    email: "owner@example.com",
    mobile: null,
    passwordHash,
    roleKeys: ["owner"],
    status: "active",
    primaryOwner: true,
    branchId: null,
  });
  const manager = await db.User.create({
    tenantId: operatorId,
    kind: "staff",
    email: "manager@example.com",
    mobile: null,
    passwordHash,
    roleKeys: ["branch_manager"],
    status: "active",
    primaryOwner: false,
    branchId,
  });
  const counter = await db.User.create({
    tenantId: operatorId,
    kind: "staff",
    email: "counter@example.com",
    mobile: null,
    passwordHash,
    roleKeys: ["counter_staff"],
    status: "active",
    primaryOwner: false,
    branchId,
  });
  ownerToken = await loginStaff(owner.email);
  branchManagerToken = await loginStaff(manager.email);
  counterToken = await loginStaff(counter.email);
  passengerAToken = await loginPassenger("+8801711000001");
  passengerBToken = await loginPassenger("+8801711000002");
}, 120_000);

describe("paid cancellation and refund calculation", () => {
  it("refunds in full when the snapshot tier deducts 0% and syncs all statuses", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [
      { hoursBefore: 48, deductionBps: 0 },
      { hoursBefore: 24, deductionBps: 2500 },
      { hoursBefore: 2, deductionBps: 5000 },
    ]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef, {
      reason: "change_of_plan",
    });
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.booking.status).toBe("cancelled");
    expect(cancelled.body.data.refund.refundRef).toMatch(/^RFD-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(cancelled.body.data.refund.status).toBe("completed");
    expect(cancelled.body.data.refund.amountPoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(cancelled.body.data.refund.deductionPoisha).toBe(0);
    expect(cancelled.body.data.refund.policy.deductionBps).toBe(0);
    expect(cancelled.body.data.refund.gatewayRefundId).toBeTruthy();

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
    expect(seat!.bookingId).toBeNull();
    expect(seat!.occupiedSegments).toHaveLength(0);

    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("refunded");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.paymentStatus).toBe("refunded");
    expect(reloaded!.cancelledAt).toBeTruthy();
    expect(reloaded!.cancelReason).toBe("change_of_plan");
    expect(await db.OutboxEvent.countDocuments({ type: "RefundCompleted" })).toBe(1);
    expect(await db.OutboxEvent.countDocuments({ type: "BookingCancelled" })).toBe(1);
    expect(await db.OutboxEvent.countDocuments({ type: "SeatsReleased" })).toBe(1);
  });

  it("applies the snapshot tier deduction in integer poisha", async () => {
    const tripId = await createOpenTrip(30 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [
      { hoursBefore: 48, deductionBps: 0 },
      { hoursBefore: 24, deductionBps: 2500 },
      { hoursBefore: 2, deductionBps: 5000 },
    ]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.amountPoisha).toBe(90_000);
    expect(cancelled.body.data.refund.deductionPoisha).toBe(30_000);
    expect(cancelled.body.data.refund.policy).toMatchObject({
      appliedTierHoursBefore: 24,
      deductionBps: 2500,
    });

    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("partially_refunded");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.paymentStatus).toBe("partially_refunded");
  });

  it("cancels individual seats partially, then the rest, never exceeding the paid total", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A", "1B"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const partial = await cancelViaApi(passengerAToken, booking.bookingRef, {
      seatKeys: ["1A"],
    });
    expect(partial.status).toBe(201);
    expect(partial.body.data.booking.status).toBe("partially_cancelled");
    expect(partial.body.data.refund.amountPoisha).toBe(PER_SEAT_FARE_POISHA);

    const seatA = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    const seatB = await db.TripSeat.findOne({ tripId, seatKey: "1B" }).lean();
    expect(seatA!.status).toBe("available");
    expect(seatB!.status).toBe("sold");
    expect(seatB!.bookingId?.toString()).toBe(
      (await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean())!._id.toString(),
    );

    const rest = await cancelViaApi(passengerAToken, booking.bookingRef, {
      seatKeys: ["1B"],
    });
    expect(rest.status).toBe(201);
    expect(rest.body.data.booking.status).toBe("cancelled");

    const refunds = await db.Refund.find({
      bookingId: (await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean())!._id,
      status: "completed",
    }).lean();
    const total = refunds.reduce((sum, row) => sum + row.amountPoisha, 0);
    expect(total).toBe(2 * PER_SEAT_FARE_POISHA);
    expect(total).toBeLessThanOrEqual(2 * PER_SEAT_FARE_POISHA);

    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("refunded");
  });

  it("only releases the cancelling booking's own seats", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const bookingA = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    const bookingB = await makeConfirmedBooking(passengerBToken, tripId, ["1B"]);
    await seedPolicy(bookingA.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const cancelled = await cancelViaApi(passengerAToken, bookingA.bookingRef);
    expect(cancelled.status).toBe(201);

    const seatB = await db.TripSeat.findOne({ tripId, seatKey: "1B" }).lean();
    expect(seatB!.status).toBe("sold");
    const bookingBReloaded = await db.Booking.findOne({ bookingRef: bookingB.bookingRef }).lean();
    expect(bookingBReloaded!.status).toBe("confirmed");
  });

  it("records a zero-amount completed refund at a 100% deduction tier without touching payment status", async () => {
    const tripId = await createOpenTrip(30 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 24, deductionBps: 10000 }]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.status).toBe("completed");
    expect(cancelled.body.data.refund.amountPoisha).toBe(0);
    expect(cancelled.body.data.refund.deductionPoisha).toBe(PER_SEAT_FARE_POISHA);

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("verified");
  });
});

describe("cancellation eligibility", () => {
  it("rejects paid cancellation when no policy was snapshotted", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.error.code).toBe("RULE_CANCELLATION_POLICY_NOT_CONFIGURED");

    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("sold");
    expect(await db.Refund.countDocuments({})).toBe(0);
  });

  it("rejects cancellation below the smallest tier window", async () => {
    const tripId = await createOpenTrip(1 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [
      { hoursBefore: 48, deductionBps: 0 },
      { hoursBefore: 2, deductionBps: 5000 },
    ]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.error.code).toBe("RULE_CANCELLATION_WINDOW_CLOSED");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
  });

  it("rejects cancellation after departure", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 0, deductionBps: 0 }]);
    await db.Trip.updateOne(
      { _id: tripId },
      { $set: { departureAtUtc: new Date(Date.now() - 60_000) } },
    );

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.error.code).toBe("RULE_CANCELLATION_WINDOW_CLOSED");
    expect(await db.Refund.countDocuments({})).toBe(0);
  });

  it("rejects unknown seat keys on partial cancellation", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef, {
      seatKeys: ["9Z"],
    });
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.error.code).toBe("VAL_CANCELLATION_SEATS");
    expect(await db.Refund.countDocuments({})).toBe(0);
  });

  it("fully refunds as operator type when the trip was cancelled", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await db.Trip.updateOne({ _id: tripId }, { $set: { status: "cancelled" } });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.type).toBe("operator");
    expect(cancelled.body.data.refund.amountPoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(cancelled.body.data.refund.deductionPoisha).toBe(0);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  });
});

describe("unpaid cancellation", () => {
  it("cancels a payment_pending booking with no refund record and releases held seats", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    expect(paid.status).toBe(200);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef, {
      reason: "change_of_plan",
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.booking.status).toBe("cancelled");
    expect(cancelled.body.data.refund).toBeNull();
    expect(await db.Refund.countDocuments({})).toBe(0);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("available");
  });

  it("rejects partial cancellation of an unpaid booking", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A", "1B"]);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef, {
      seatKeys: ["1A"],
    });
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.error.code).toBe("VAL_CANCELLATION_SEATS");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("locked");
  });
});

describe("duplicate and concurrent cancellation", () => {
  it("is idempotent on sequential duplicate cancellation", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const first = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(first.status).toBe(201);
    const second = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(second.body.data.booking.status).toBe("cancelled");
    expect(second.body.data.refund.refundRef).toBe(first.body.data.refund.refundRef);
    expect(await db.Refund.countDocuments({})).toBe(1);
  });

  it("creates exactly one refund under concurrent cancellation", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A", "1B"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => cancelViaApi(passengerAToken, booking.bookingRef)),
    );
    for (const result of results) {
      expect([200, 201, 409, 422]).toContain(result.status);
    }
    expect(await db.Refund.countDocuments({ bookingRef: booking.bookingRef })).toBe(1);
    expect(await db.OutboxEvent.countDocuments({ type: "RefundCompleted" })).toBe(1);
    const onlyRefund = await db.Refund.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(mockGatewayAdapter.refundCallCount(onlyRefund!.refundRef)).toBe(1);
    const seats = await db.TripSeat.find({ tripId, seatKey: { $in: ["1A", "1B"] } }).lean();
    for (const seat of seats) {
      expect(seat.status).toBe("available");
    }
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("cancelled");
  });
});

describe("authorization and maker-checker", () => {
  it("denies foreign passengers and anonymous callers", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);

    const foreign = await cancelViaApi(passengerBToken, booking.bookingRef);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe("NF_BOOKING");

    const anonymous = await request(app)
      .post(`/api/v1/bookings/${booking.bookingRef}/cancel`)
      .set("Idempotency-Key", key())
      .send({});
    expect(anonymous.status).toBe(401);
    expect(await db.Refund.countDocuments({})).toBe(0);
  });

  it("requires approval by a different user within the role limit for staff cancellations", async () => {
    const tripId = await createOpenTrip(30 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 24, deductionBps: 2500 }]);

    const byManager = await cancelViaApi(branchManagerToken, booking.bookingRef);
    expect(byManager.status).toBe(201);
    expect(byManager.body.data.refund.status).toBe("requested");
    expect(byManager.body.data.refund.amountPoisha).toBe(90_000);
    const refundRef = byManager.body.data.refund.refundRef as string;

    const selfApprove = await request(app)
      .post(`/api/v1/refunds/${refundRef}/approve`)
      .set(auth(branchManagerToken))
      .set("Idempotency-Key", key())
      .send({ decision: "approve" });
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.body.error.code).toBe("SEPARATION_OF_DUTIES");

    const byCounter = await request(app)
      .post(`/api/v1/refunds/${refundRef}/approve`)
      .set(auth(counterToken))
      .set("Idempotency-Key", key())
      .send({ decision: "approve" });
    expect(byCounter.status).toBe(403);

    const byOwner = await request(app)
      .post(`/api/v1/refunds/${refundRef}/approve`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ decision: "approve" });
    expect(byOwner.status).toBe(200);
    expect(byOwner.body.data.refund.status).toBe("completed");
    expect(byOwner.body.data.refund.approvedBy).toBeTruthy();

    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("partially_refunded");
  });

  it("enforces the branch manager approval limit", async () => {
    const tripId = await createOpenTrip(30 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 24, deductionBps: 2500 }]);

    const byCounter = await cancelViaApi(counterToken, booking.bookingRef);
    expect(byCounter.status).toBe(201);
    expect(byCounter.body.data.refund.status).toBe("requested");
    const refundRef = byCounter.body.data.refund.refundRef as string;

    const byManager = await request(app)
      .post(`/api/v1/refunds/${refundRef}/approve`)
      .set(auth(branchManagerToken))
      .set("Idempotency-Key", key())
      .send({ decision: "approve" });
    expect(byManager.status).toBe(403);
    expect(byManager.body.error.code).toBe("AUTHZ_FORBIDDEN");
    expect(byManager.body.error.details.limitPoisha).toBe(25_000);

    const rejected = await request(app)
      .post(`/api/v1/refunds/${refundRef}/approve`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ decision: "reject", note: "Verify with passenger" });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.refund.status).toBe("failed");
    expect(rejected.body.data.refund.failureCode).toBe("REFUND_REJECTED");
    expect(
      await db.OutboxEvent.countDocuments({
        type: "RefundManualPayoutRequired",
        "payload.refundRef": refundRef,
      }),
    ).toBe(1);
    const paymentAfterReject = await paymentByBooking(booking.bookingRef);
    expect(paymentAfterReject!.status).toBe("verified");

    const retryRejected = await request(app)
      .post(`/api/v1/refunds/${refundRef}/retry`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(retryRejected.status).toBe(409);
    expect(retryRejected.body.error.code).toBe("CONFLICT_REFUND_STATE");
  });

  it("does not auto-approve a staff cancellation on a cancelled trip", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await db.Trip.updateOne({ _id: tripId }, { $set: { status: "cancelled" } });

    const cancelled = await cancelViaApi(counterToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.type).toBe("operator");
    expect(cancelled.body.data.refund.status).toBe("requested");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("verified");
  });
});

describe("refund processing, verification and reconciliation", () => {
  it("keeps a pending gateway refund processing until the reconciler verifies success", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    mockGatewayAdapter.setDefaultRefundOutcome({ status: "pending" });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.status).toBe("processing");
    expect(cancelled.body.data.refund.gatewayRefundId).toBeTruthy();
    const paymentPending = await paymentByBooking(booking.bookingRef);
    expect(paymentPending!.status).toBe("verified");

    mockGatewayAdapter.setDefaultRefundOutcome({ status: "success" });
    const result = await reconcileRefunds({ staleMs: 0 });
    expect(result.completed).toBeGreaterThanOrEqual(1);

    const refund = await db.Refund.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(refund!.status).toBe("completed");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("refunded");
  });

  it("marks gateway-failed refunds failed without touching payment status, then retries to completion", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    mockGatewayAdapter.setDefaultRefundOutcome({
      status: "failed",
      failureCode: "GW_DECLINED",
    });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.status).toBe("failed");
    expect(cancelled.body.data.refund.failureCode).toBe("DEP_GATEWAY_REFUND_FAILED");
    const paymentAfterFail = await paymentByBooking(booking.bookingRef);
    expect(paymentAfterFail!.status).toBe("verified");
    const bookingAfterFail = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(bookingAfterFail!.paymentStatus).toBe("paid");

    mockGatewayAdapter.setDefaultRefundOutcome({ status: "success" });
    const retried = await request(app)
      .post(`/api/v1/refunds/${cancelled.body.data.refund.refundRef}/retry`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(retried.status).toBe(200);
    expect(retried.body.data.refund.status).toBe("completed");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("refunded");
  });

  it("fails refunds on an unconfigured gateway instead of assuming success", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    await db.Payment.updateOne({ bookingRef: booking.bookingRef }, { $set: { gateway: "bkash" } });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.status).toBe("failed");
    expect(cancelled.body.data.refund.failureCode).toBe("DEP_GATEWAY_NOT_CONFIGURED");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("verified");
  });

  it("refuses retries after the attempt cap", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    mockGatewayAdapter.setDefaultRefundOutcome({ status: "failed" });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    const refundRef = cancelled.body.data.refund.refundRef as string;
    await db.Refund.updateOne({ refundRef }, { $set: { attemptCount: 5 } });

    const retried = await request(app)
      .post(`/api/v1/refunds/${refundRef}/retry`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(retried.status).toBe(422);
    expect(retried.body.error.code).toBe("RULE_REFUND_ATTEMPTS_EXHAUSTED");
  });

  it("never completes a refund on a success response with a missing amount", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    mockGatewayAdapter.setDefaultRefundOutcome({ status: "success", amountPoisha: null });

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data.refund.status).toBe("processing");
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("verified");
  });

  it("verifies a processing refund on status read", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    mockGatewayAdapter.setDefaultRefundOutcome({ status: "pending" });
    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    const refundRef = cancelled.body.data.refund.refundRef as string;

    mockGatewayAdapter.setDefaultRefundOutcome({ status: "success" });
    const read = await request(app).get(`/api/v1/refunds/${refundRef}`).set(auth(passengerAToken));
    expect(read.status).toBe(200);
    expect(read.body.data.refund.status).toBe("completed");
  });
});

describe("recovery refunds for captured payments that cannot confirm", () => {
  async function lateSuccessScenario() {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const bookingA = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, bookingA.bookingRef);
    expect(paid.status).toBe(200);
    await setMockOutcome(bookingA.bookingRef, { status: "success" });

    const past = new Date(Date.now() - 60_000);
    const hold = await db.SeatHold.findOne({ holdRef: bookingA.holdRef }).lean();
    await db.SeatHold.updateOne({ _id: hold!._id }, { $set: { expiresAt: past } });
    await db.TripSeat.updateMany(
      { tripId: hold!.tripId, holdId: hold!._id },
      { $set: { holdExpiresAt: past } },
    );
    await expireSeatHolds({});

    // Passenger B takes the freed seat with a hold (A's still-active booking
    // seats structurally block a second booking on the same seat).
    const holdB = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1A"] });
    expect(holdB.status).toBe(201);
    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("refund_required");
    return { tripId, bookingA, holdRefB: holdB.body.data.holdRef as string };
  }

  it("executes a recovery refund on staff initiation exactly once", async () => {
    const { tripId, bookingA, holdRefB } = await lateSuccessScenario();

    const initiated = await request(app)
      .post(`/api/v1/bookings/${bookingA.bookingRef}/refund`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ reason: "late_success_seats_unavailable" });
    expect(initiated.status).toBe(201);
    expect(initiated.body.data.refund.type).toBe("recovery");
    expect(initiated.body.data.refund.status).toBe("completed");
    expect(initiated.body.data.refund.amountPoisha).toBe(PER_SEAT_FARE_POISHA);

    const again = await request(app)
      .post(`/api/v1/bookings/${bookingA.bookingRef}/refund`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(again.status).toBe(201);
    expect(again.body.data.refund.refundRef).toBe(initiated.body.data.refund.refundRef);
    expect(await db.Refund.countDocuments({ type: "recovery" })).toBe(1);

    const payment = await paymentByBooking(bookingA.bookingRef);
    expect(payment!.status).toBe("refunded");
    const seat = await db.TripSeat.findOne({ seatKey: "1A", tripId }).lean();
    expect(seat!.status).toBe("held");
    const holdB = await db.SeatHold.findOne({ holdRef: holdRefB }).lean();
    expect(seat!.holdId?.toString()).toBe(holdB!._id.toString());
  });

  it("creates and completes recovery refunds from the reconciler", async () => {
    const { bookingA } = await lateSuccessScenario();

    const result = await reconcileRefunds({});
    expect(result.recoveryCreated).toBe(1);
    expect(result.completed).toBeGreaterThanOrEqual(1);

    const refund = await db.Refund.findOne({
      bookingRef: bookingA.bookingRef,
      type: "recovery",
    }).lean();
    expect(refund!.status).toBe("completed");
    expect(refund!.requestedByType).toBe("system");
    const payment = await paymentByBooking(bookingA.bookingRef);
    expect(payment!.status).toBe("refunded");
  });

  it("collects a payment captured after an unpaid cancellation as recovery", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    expect(paid.status).toBe(200);

    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    expect(cancelled.status).toBe(200);

    await setMockOutcome(booking.bookingRef, { status: "success" });
    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("refund_required");

    const result = await reconcileRefunds({});
    expect(result.recoveryCreated).toBe(1);
    const payment = await paymentByBooking(booking.bookingRef);
    expect(payment!.status).toBe("refunded");
  });
});

describe("refund reads and rescheduling boundary", () => {
  it("scopes cancellation details and refund lists by ownership and tenant", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await seedPolicy(booking.bookingRef, [{ hoursBefore: 48, deductionBps: 0 }]);
    const cancelled = await cancelViaApi(passengerAToken, booking.bookingRef);
    const refundRef = cancelled.body.data.refund.refundRef as string;

    const details = await request(app)
      .get(`/api/v1/bookings/${booking.bookingRef}/cancellation`)
      .set(auth(passengerAToken));
    expect(details.status).toBe(200);
    expect(details.body.data.cancellation.status).toBe("cancelled");
    expect(details.body.data.refunds).toHaveLength(1);
    expect(details.body.data.refunds[0].refundRef).toBe(refundRef);

    const foreign = await request(app)
      .get(`/api/v1/bookings/${booking.bookingRef}/cancellation`)
      .set(auth(passengerBToken));
    expect(foreign.status).toBe(404);

    const ownList = await request(app).get("/api/v1/refunds").set(auth(passengerAToken));
    expect(ownList.status).toBe(200);
    expect(ownList.body.data.refunds).toHaveLength(1);

    const foreignList = await request(app).get("/api/v1/refunds").set(auth(passengerBToken));
    expect(foreignList.body.data.refunds).toHaveLength(0);

    const staffNoOperator = await request(app).get("/api/v1/refunds").set(auth(ownerToken));
    expect(staffNoOperator.status).toBe(422);

    const staffList = await request(app)
      .get(`/api/v1/refunds?operatorId=${operatorId}&status=completed`)
      .set(auth(ownerToken));
    expect(staffList.status).toBe(200);
    expect(staffList.body.data.refunds).toHaveLength(1);

    const foreignRefundRead = await request(app)
      .get(`/api/v1/refunds/${refundRef}`)
      .set(auth(passengerBToken));
    expect(foreignRefundRead.status).toBe(404);
  });

  it("does not expose a passenger rescheduling endpoint (unsupported by policy)", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);

    const reschedule = await request(app)
      .post(`/api/v1/bookings/${booking.bookingRef}/reschedule`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ tripId, seatKeys: ["1B"] });
    expect(reschedule.status).toBe(404);
  });
});
