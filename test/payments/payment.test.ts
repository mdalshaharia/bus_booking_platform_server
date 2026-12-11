import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  expireSeatHolds,
  hashPassword,
  mockGatewayAdapter,
  reconcilePendingPayments,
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
let ownerToken: string;
let passengerAToken: string;
let passengerBToken: string;

const PASSWORD = "StrongPassword123";
const SEAT_KEYS = ["1A", "1B", "1C", "2A", "2B", "2C"];
const PER_SEAT_FARE_POISHA = 120_000;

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

function payViaApi(
  token: string,
  bookingRef: string,
  idempotencyKey: string = key(),
  gateway = "mock",
) {
  return request(app)
    .post(`/api/v1/bookings/${bookingRef}/pay`)
    .set(auth(token))
    .set("Idempotency-Key", idempotencyKey)
    .send({ gateway });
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

async function makeHoldDue(holdRef: string): Promise<void> {
  const past = new Date(Date.now() - 60_000);
  const hold = await db.SeatHold.findOne({ holdRef }).lean();
  await db.SeatHold.updateOne({ _id: hold!._id }, { $set: { expiresAt: past } });
  await db.TripSeat.updateMany(
    { tripId: hold!.tripId, holdId: hold!._id },
    { $set: { holdExpiresAt: past } },
  );
}

function signedWebhook(merchantTxnId: string, status: string, amountPoisha: number, valid = true) {
  const raw = mockGatewayAdapter.buildWebhookPayload({ merchantTxnId, status, amountPoisha });
  const signature = valid ? mockGatewayAdapter.signWebhook(raw) : "0".repeat(64);
  return request(app)
    .post("/api/v1/webhooks/mock")
    .set("Content-Type", "application/json")
    .set("x-mock-signature", signature)
    .send(raw.toString("utf8"));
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
    registrationNo: "DHAKA-PAY-1",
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
  ownerToken = await loginStaff(owner.email);
  passengerAToken = await loginPassenger("+8801711000001");
  passengerBToken = await loginPassenger("+8801711000002");
}, 120_000);

describe("payment initiation", () => {
  it("initiates payment with the server-frozen amount and moves the booking to payment_pending", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);

    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    expect(paid.status).toBe(200);
    const payment = paid.body.data.payment;
    expect(payment.paymentRef).toMatch(/^PAY-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(payment.status).toBe("pending");
    expect(payment.amountPoisha).toBe(PER_SEAT_FARE_POISHA);
    expect(payment.currency).toBe("BDT");
    expect(payment.gateway).toBe("mock");
    expect(payment.redirectUrl).toContain("mock-gateway.invalid");
    expect(payment.bookingStatus).toBe("payment_pending");
    expect(payment.bookingPaymentStatus).toBe("pending");

    const stored = await paymentByBooking(booking.bookingRef);
    expect(stored!.status).toBe("pending");
    expect(stored!.merchantTxnId).toBe(`${booking.bookingRef}-t1`);
    expect(stored!.gatewayTxnId).toBeTruthy();
    const attempt = await db.PaymentAttempt.findOne({ paymentId: stored!._id }).lean();
    expect(attempt!.redirectUrl).toContain("mock-gateway.invalid");

    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("payment_pending");
    expect(reloaded!.paymentStatus).toBe("pending");
  });

  it("fails initiation cleanly when the gateway cannot create a session, then allows retry", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    mockGatewayAdapter.setCreateSessionError(new Error("gateway down"));

    const failed = await payViaApi(passengerAToken, booking.bookingRef);
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe("DEP_GATEWAY_SESSION_FAILED");
    const stored = await paymentByBooking(booking.bookingRef);
    expect(stored!.status).toBe("failed");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("payment_pending");
    expect(reloaded!.paymentStatus).toBe("failed");

    mockGatewayAdapter.setCreateSessionError(null);
    const retried = await payViaApi(passengerAToken, booking.bookingRef);
    expect(retried.status).toBe(200);
    expect(retried.body.data.payment.status).toBe("pending");
    expect(await db.Payment.countDocuments({ bookingId: stored!.bookingId })).toBe(2);
  });

  it("rejects unconfigured gateways and client-supplied amounts", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);

    const unconfigured = await payViaApi(passengerAToken, booking.bookingRef, key(), "bkash");
    expect(unconfigured.status).toBe(422);
    expect(unconfigured.body.error.code).toBe("DEP_GATEWAY_NOT_CONFIGURED");

    const withAmount = await request(app)
      .post(`/api/v1/bookings/${booking.bookingRef}/pay`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ gateway: "mock", amountPoisha: 1 });
    expect(withAmount.status).toBe(400);
    expect(await db.Payment.countDocuments({})).toBe(0);
  });

  it("resumes the same payment on repeated requests and replays by idempotency key", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const idemKey = key();

    const first = await payViaApi(passengerAToken, booking.bookingRef, idemKey);
    expect(first.status).toBe(200);

    const replay = await payViaApi(passengerAToken, booking.bookingRef, idemKey);
    expect(replay.status).toBe(200);
    expect(replay.body.data.payment.paymentRef).toBe(first.body.data.payment.paymentRef);

    const resumed = await payViaApi(passengerAToken, booking.bookingRef);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.payment.paymentRef).toBe(first.body.data.payment.paymentRef);
    expect(await db.Payment.countDocuments({ bookingRef: booking.bookingRef })).toBe(1);
  });
});

describe("payment verification and booking synchronization", () => {
  it("confirms the booking and sells the seats on verified success, idempotently", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A", "1B"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    const paymentRef = paid.body.data.payment.paymentRef;
    await setMockOutcome(booking.bookingRef, { status: "success" });

    const status = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.status).toBe(200);
    expect(status.body.data.payment.status).toBe("verified");
    expect(status.body.data.payment.bookingStatus).toBe("confirmed");
    expect(status.body.data.payment.bookingPaymentStatus).toBe("paid");
    expect(status.body.data.payment.verifiedAt).toBeTruthy();

    const again = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(again.status).toBe(200);
    expect(again.body.data.payment.status).toBe("verified");

    const seats = await db.TripSeat.find({ tripId, seatKey: { $in: ["1A", "1B"] } }).lean();
    for (const seat of seats) {
      expect(seat.status).toBe("sold");
      expect(seat.holdId).toBeNull();
      expect(seat.occupiedSegments).toHaveLength(1);
      expect(seat.occupiedSegments[0]).toMatchObject({ fromSeq: 0, toSeq: 1 });
    }
    const hold = await db.SeatHold.findOne({ holdRef: booking.holdRef }).lean();
    expect(hold!.status).toBe("converted");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
    expect(reloaded!.confirmedAt).toBeTruthy();
    expect(await db.OutboxEvent.countDocuments({ type: "BookingConfirmed" })).toBe(1);
    expect(await db.OutboxEvent.countDocuments({ type: "PaymentVerified" })).toBe(1);
  });

  it("keeps the booking retryable on gateway failure and cancellation", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    const paymentRef = paid.body.data.payment.paymentRef;
    await setMockOutcome(booking.bookingRef, { status: "failed", failureCode: "DECLINED" });

    const status = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("failed");
    expect(status.body.data.payment.failureCode).toBe("DECLINED");
    expect(status.body.data.payment.bookingStatus).toBe("payment_pending");
    expect(status.body.data.payment.bookingPaymentStatus).toBe("failed");
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("held");

    const booking2 = await makeBooking(passengerAToken, tripId, ["1B"]);
    const paid2 = await payViaApi(passengerAToken, booking2.bookingRef);
    await setMockOutcome(booking2.bookingRef, { status: "cancelled" });
    const cancelled = await request(app)
      .get(`/api/v1/payments/${paid2.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(cancelled.body.data.payment.status).toBe("failed");
    expect(cancelled.body.data.payment.bookingStatus).toBe("payment_pending");
  });

  it("never confirms on pending or unknown gateway status", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    const paymentRef = paid.body.data.payment.paymentRef;

    const pending = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(pending.body.data.payment.status).toBe("pending");
    expect(pending.body.data.payment.bookingStatus).toBe("payment_pending");

    await setMockOutcome(booking.bookingRef, { status: "unknown" });
    const unknown = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(unknown.body.data.payment.status).toBe("pending");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("payment_pending");
  });

  it("blocks confirmation on amount mismatch and currency mismatch", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, {
      status: "success",
      amountPoisha: PER_SEAT_FARE_POISHA - 1,
    });
    const amountStatus = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(amountStatus.body.data.payment.status).toBe("refund_required");
    expect(amountStatus.body.data.payment.refundRequiredAt).toBeTruthy();
    expect(amountStatus.body.data.payment.failureCode).toBe("AMOUNT_MISMATCH");
    expect(amountStatus.body.data.payment.bookingStatus).toBe("payment_pending");
    expect(await db.OutboxEvent.countDocuments({ type: "PaymentMismatch" })).toBe(1);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("held");

    const booking2 = await makeBooking(passengerAToken, tripId, ["1B"]);
    const paid2 = await payViaApi(passengerAToken, booking2.bookingRef);
    await setMockOutcome(booking2.bookingRef, { status: "success", currency: "USD" });
    const currencyStatus = await request(app)
      .get(`/api/v1/payments/${paid2.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(currencyStatus.body.data.payment.failureCode).toBe("CURRENCY_MISMATCH");
    const reloaded2 = await db.Booking.findOne({ bookingRef: booking2.bookingRef }).lean();
    expect(reloaded2!.status).toBe("payment_pending");
  });

  it("returns 404 for an invalid payment reference", async () => {
    const missing = await request(app)
      .get("/api/v1/payments/PAY-01AAAAAAAAAAAAAAAAAAAAAAAA/status")
      .set(auth(passengerAToken));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("NF_PAYMENT");
  });

  it("confirms a late success after hold expiry when seats are still free", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "success" });

    await makeHoldDue(booking.holdRef!);
    const expired = await expireSeatHolds({});
    expect(expired.expired).toBeGreaterThan(0);
    const seatBefore = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seatBefore!.status).toBe("available");

    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("verified");
    expect(status.body.data.payment.bookingStatus).toBe("confirmed");
    const seatAfter = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seatAfter!.status).toBe("sold");
    expect(seatAfter!.occupiedSegments).toHaveLength(1);
  });

  it("requires a refund instead of double-selling when late-success seats are gone", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "success" });

    await makeHoldDue(booking.holdRef!);
    await expireSeatHolds({});

    // Another passenger now holds the seat (their booking creation is blocked
    // by the still-active payment_pending booking seat — the no-double-sell
    // guard — but the seat itself is held by the other passenger).
    const otherHoldResponse = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1A"] });
    expect(otherHoldResponse.status).toBe(201);
    const otherHoldRef = otherHoldResponse.body.data.holdRef as string;

    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("refund_required");
    expect(status.body.data.payment.refundRequiredAt).toBeTruthy();
    expect(status.body.data.payment.bookingStatus).not.toBe("confirmed");

    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("held");
    const otherHold = await db.SeatHold.findOne({ holdRef: otherHoldRef }).lean();
    expect(seat!.holdId!.toString()).toBe(otherHold!._id.toString());
    expect(await db.OutboxEvent.countDocuments({ type: "PaymentRefundRequired" })).toBe(1);
    expect(await db.OutboxEvent.countDocuments({ type: "BookingConfirmed" })).toBe(0);
  });

  it("reconciles delayed notifications for stale pending payments", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "success" });
    await db.Payment.updateOne(
      { bookingRef: booking.bookingRef },
      { $set: { updatedAt: new Date(Date.now() - 10 * 60_000) } },
      { timestamps: false },
    );

    const result = await reconcilePendingPayments({ staleMs: 60_000 });
    expect(result.scanned).toBe(1);
    expect(result.confirmed).toBe(1);
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
  });
});

describe("webhooks", () => {
  it("confirms once on a signed webhook and dedupes repeat deliveries", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await setMockOutcome(booking.bookingRef, { status: "success" });

    const first = await signedWebhook(payment.merchantTxnId, "success", PER_SEAT_FARE_POISHA);
    expect(first.status).toBe(200);
    expect(first.body.data.received).toBe(true);
    expect(first.body.data.duplicate).toBe(false);

    const second = await signedWebhook(payment.merchantTxnId, "success", PER_SEAT_FARE_POISHA);
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);

    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
    expect(await db.OutboxEvent.countDocuments({ type: "BookingConfirmed" })).toBe(1);
    expect(await db.GatewayCallback.countDocuments({ outcome: "processed" })).toBe(1);
  });

  it("rejects invalid signatures without touching the booking", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await paymentByBooking(booking.bookingRef);

    const rejected = await signedWebhook(
      payment!.merchantTxnId,
      "success",
      PER_SEAT_FARE_POISHA,
      false,
    );
    expect(rejected.status).toBe(401);
    expect(rejected.body.error.code).toBe("AUTH_WEBHOOK_SIGNATURE_INVALID");
    expect(await db.GatewayCallback.countDocuments({ outcome: "rejected_signature" })).toBe(1);
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("payment_pending");
  });

  it("records webhooks for unknown merchant transactions", async () => {
    const unknown = await signedWebhook("BKG-UNKNOWN-t1", "success", PER_SEAT_FARE_POISHA);
    expect(unknown.status).toBe(200);
    expect(await db.GatewayCallback.countDocuments({ outcome: "payment_not_found" })).toBe(1);
  });

  it("does not trust the webhook-claimed amount — verification still governs", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await paymentByBooking(booking.bookingRef);
    // Gateway verify says failed even though the webhook claims success.
    await setMockOutcome(booking.bookingRef, { status: "failed" });

    const webhook = await signedWebhook(payment!.merchantTxnId, "success", PER_SEAT_FARE_POISHA);
    expect(webhook.status).toBe(200);
    const stored = await paymentByBooking(booking.bookingRef);
    expect(stored!.status).toBe("failed");
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("payment_pending");
  });
});

describe("payment access control and history", () => {
  it("denies foreign passengers and anonymous callers", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    const paymentRef = paid.body.data.payment.paymentRef;

    const foreignStatus = await request(app)
      .get(`/api/v1/payments/${paymentRef}/status`)
      .set(auth(passengerBToken));
    expect(foreignStatus.status).toBe(404);

    const foreignPay = await payViaApi(passengerBToken, booking.bookingRef);
    expect(foreignPay.status).toBe(404);

    const anonymous = await request(app)
      .post(`/api/v1/bookings/${booking.bookingRef}/pay`)
      .set("Idempotency-Key", key())
      .send({ gateway: "mock" });
    expect(anonymous.status).toBe(401);

    const anonymousStatus = await request(app).get(`/api/v1/payments/${paymentRef}/status`);
    expect(anonymousStatus.status).toBe(401);
  });

  it("serves passenger history and operator-scoped staff lists", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);

    const mine = await request(app).get("/api/v1/payments").set(auth(passengerAToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.payments).toHaveLength(1);
    expect(mine.body.data.payments[0].bookingRef).toBe(booking.bookingRef);
    expect(mine.body.data.payments[0].amountPoisha).toBe(PER_SEAT_FARE_POISHA);

    const foreign = await request(app).get("/api/v1/payments").set(auth(passengerBToken));
    expect(foreign.body.data.payments).toHaveLength(0);

    const staffList = await request(app)
      .get(`/api/v1/payments?operatorId=${operatorId}`)
      .set(auth(ownerToken));
    expect(staffList.status).toBe(200);
    expect(staffList.body.data.payments).toHaveLength(1);

    const details = await request(app)
      .get(`/api/v1/payments/${mine.body.data.payments[0].paymentRef}`)
      .set(auth(ownerToken));
    expect(details.status).toBe(200);
    expect(details.body.data.payment.gateway).toBe("mock");
  });
});

describe("concurrency and recovery hardening", () => {
  it("sells nothing when one seat of a multi-seat late success is gone", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A", "1B"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "success" });

    await makeHoldDue(booking.holdRef!);
    await expireSeatHolds({});

    const otherHold = await request(app)
      .post(`/api/v1/trips/${tripId}/holds`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({ seatKeys: ["1B"] });
    expect(otherHold.status).toBe(201);

    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("refund_required");

    const seatA = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    const seatB = await db.TripSeat.findOne({ tripId, seatKey: "1B" }).lean();
    expect(seatA!.status).toBe("available");
    expect(seatB!.status).toBe("held");
    expect(await db.OutboxEvent.countDocuments({ type: "BookingConfirmed" })).toBe(0);
  });

  it("confirms exactly once under concurrent duplicate webhooks", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await setMockOutcome(booking.bookingRef, { status: "success" });

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        signedWebhook(payment.merchantTxnId, "success", PER_SEAT_FARE_POISHA),
      ),
    );
    for (const result of results) {
      expect([200, 409]).toContain(result.status);
    }
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
    expect(await db.OutboxEvent.countDocuments({ type: "BookingConfirmed" })).toBe(1);
    const seat = await db.TripSeat.findOne({ tripId, seatKey: "1A" }).lean();
    expect(seat!.status).toBe("sold");
  });

  it("creates exactly one payment under concurrent initiation", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => payViaApi(passengerAToken, booking.bookingRef)),
    );
    const paymentRefs = new Set(
      results
        .filter((result) => result.status === 200)
        .map((result) => result.body.data.payment.paymentRef as string),
    );
    expect(paymentRefs.size).toBeLessThanOrEqual(1);
    expect(await db.Payment.countDocuments({ bookingRef: booking.bookingRef })).toBe(1);
  });

  it("recovers a failed-then-success payment via a later webhook", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await setMockOutcome(booking.bookingRef, { status: "failed" });

    const failedStatus = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(failedStatus.body.data.payment.status).toBe("failed");

    await setMockOutcome(booking.bookingRef, { status: "success" });
    const webhook = await signedWebhook(
      payment.merchantTxnId,
      "success",
      PER_SEAT_FARE_POISHA,
      true,
    );
    expect(webhook.status).toBe(200);
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
  });

  it("does not let a forged webhook poison the dedupe slot of the real one", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await payViaApi(passengerAToken, booking.bookingRef);
    const payment = await setMockOutcome(booking.bookingRef, { status: "success" });

    const forged = await signedWebhook(
      payment.merchantTxnId,
      "success",
      PER_SEAT_FARE_POISHA,
      false,
    );
    expect(forged.status).toBe(401);

    const legit = await signedWebhook(payment.merchantTxnId, "success", PER_SEAT_FARE_POISHA, true);
    expect(legit.status).toBe(200);
    expect(legit.body.data.duplicate).toBe(false);
    const reloaded = await db.Booking.findOne({ bookingRef: booking.bookingRef }).lean();
    expect(reloaded!.status).toBe("confirmed");
  });
});
