import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Express } from "express";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { io as ioClient, type Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  configureNotifications,
  deliverPendingJobs,
  handleNotificationEvent,
  hashPassword,
  MockNotificationProvider,
  mockEmailProvider,
  mockGatewayAdapter,
  mockSmsProvider,
  resetMockGateway,
  resetMockNotificationProviders,
  resetNotificationsRuntime,
  scheduleDepartureReminders,
  type RealtimeBusMessage,
} from "@btp/modules";
import { createRealtimeServer } from "../../../realtime/src/server.js";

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
let passengerAId: string;
let passengerBId: string;
let testPrivateKey: string;
let testPublicKey: string;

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

async function makeBooking(
  token: string,
  tripId: string,
  seatKeys: string[],
  contactMobile = "+8801711000001",
) {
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
      contact: { mobile: contactMobile, email: "passenger@example.com" },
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

async function makeConfirmedBooking(
  token: string,
  tripId: string,
  seatKeys: string[],
  contactMobile?: string,
) {
  const booking = await makeBooking(token, tripId, seatKeys, contactMobile);
  const paid = await payViaApi(token, booking.bookingRef);
  expect(paid.status).toBe(200);
  await setMockOutcome(booking.bookingRef, { status: "success" });
  const status = await request(app)
    .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
    .set(auth(token));
  expect(status.body.data.payment.bookingStatus).toBe("confirmed");
  return booking;
}

async function consumeLatest(type: string, match?: (payload: Record<string, unknown>) => boolean) {
  const events = await db.OutboxEvent.find({ type }).sort({ createdAt: -1 }).limit(10).lean();
  const event = events.find((row) => !match || match(row.payload as Record<string, unknown>));
  expect(event, `expected outbox event ${type}`).toBeTruthy();
  return handleNotificationEvent({
    eventId: event!._id.toString(),
    type: event!.type,
    tenantId: event!.tenantId ?? null,
    payload: event!.payload as Record<string, unknown>,
  });
}

async function consumeEvent(event: {
  _id: unknown;
  type: string;
  tenantId: string | null;
  payload: unknown;
}) {
  return handleNotificationEvent({
    eventId: String(event._id),
    type: event.type,
    tenantId: event.tenantId ?? null,
    payload: event.payload as Record<string, unknown>,
  });
}

beforeAll(async () => {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  testPrivateKey = pair.privateKey;
  testPublicKey = pair.publicKey;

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
  process.env.AUTH_JWT_PRIVATE_KEY = pair.privateKey;
  process.env.AUTH_JWT_PUBLIC_KEY = pair.publicKey;

  db = await import("@btp/db");
  await db.connectDatabase(process.env.MONGODB_URI!);
  await Promise.all([
    db.Payment.createIndexes(),
    db.PaymentAttempt.createIndexes(),
    db.GatewayCallback.createIndexes(),
    db.Refund.createIndexes(),
    db.Notification.createIndexes(),
    db.NotificationJob.createIndexes(),
    db.NotificationDelivery.createIndexes(),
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
  resetMockNotificationProviders();
  resetNotificationsRuntime();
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
    db.Notification.deleteMany({}),
    db.NotificationJob.deleteMany({}),
    db.NotificationDelivery.deleteMany({}),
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
    registrationNo: "DHAKA-NTF-1",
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
      {
        seq: 0,
        locationId: originId,
        offsetMin: 0,
        canBoard: true,
        canDrop: false,
        landmark: "Arambagh Counter",
      },
      {
        seq: 1,
        locationId: destinationId,
        offsetMin: 120,
        canBoard: false,
        canDrop: true,
        landmark: null,
      },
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
  const passengerA = await loginPassenger("+8801711000001");
  passengerAToken = passengerA.token;
  passengerAId = passengerA.id;
  const passengerB = await loginPassenger("+8801711000002");
  passengerBToken = passengerB.token;
  passengerBId = passengerB.id;
}, 120_000);

describe("event-to-notification mapping", () => {
  it("sends the OTP code by SMS through the mock provider, deduped per event", async () => {
    const mobile = "+8801711000099";
    const requested = await request(app)
      .post("/api/v1/auth/passenger/otp/request")
      .send({ mobile });
    expect(requested.status).toBe(200);
    const event = await db.OutboxEvent.findOne({
      type: "PassengerOtpRequested",
      "payload.mobile": mobile,
    })
      .sort({ createdAt: -1 })
      .lean();
    expect(event).toBeTruthy();
    const code = (event!.payload as { code: string }).code;

    const first = await consumeEvent(event!);
    expect(first.jobsCreated).toBe(1);
    const duplicate = await consumeEvent(event!);
    expect(duplicate.jobsCreated).toBe(0);
    expect(await db.NotificationJob.countDocuments({})).toBe(1);

    const delivered = await deliverPendingJobs({});
    expect(delivered.sent).toBe(1);
    const messages = mockSmsProvider.messagesTo(mobile);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.body).toContain(code);
    const job = await db.NotificationJob.findOne({}).lean();
    expect(job!.status).toBe("sent");
    expect(job!.provider).toBe("mock-sms");
    expect((job!.vars as Record<string, unknown>)["code"]).toBeUndefined();
    const delivery = await db.NotificationDelivery.findOne({ jobId: job!._id }).lean();
    expect(delivery!.status).toBe("accepted");
    expect(delivery!.providerMessageId).toBeTruthy();
  });

  it("creates in-app notifications for booking creation and tracks unread state", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);

    const result = await consumeLatest(
      "BookingCreated",
      (p) => p.bookingRef === booking.bookingRef,
    );
    expect(result.notificationsCreated).toBe(1);

    const list = await request(app).get("/api/v1/notifications").set(auth(passengerAToken));
    expect(list.status).toBe(200);
    expect(list.body.data.notifications).toHaveLength(1);
    expect(list.body.data.notifications[0].type).toBe("booking_created");
    expect(list.body.data.notifications[0].body).toContain(booking.bookingRef);
    const notificationId = list.body.data.notifications[0].id as string;

    const unread = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set(auth(passengerAToken));
    expect(unread.body.data.unreadCount).toBe(1);

    const foreign = await request(app)
      .patch(`/api/v1/notifications/${notificationId}/read`)
      .set(auth(passengerBToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(foreign.status).toBe(404);

    const read = await request(app)
      .patch(`/api/v1/notifications/${notificationId}/read`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(read.status).toBe(200);
    expect(read.body.data.notification.readAt).toBeTruthy();

    const afterRead = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set(auth(passengerAToken));
    expect(afterRead.body.data.unreadCount).toBe(0);

    const anonymous = await request(app).get("/api/v1/notifications");
    expect(anonymous.status).toBe(401);
  });

  it("supports mark-all-read and archive", async () => {
    const tripId = await createOpenTrip();
    const bookingA = await makeBooking(passengerAToken, tripId, ["1A"]);
    const bookingB = await makeBooking(passengerAToken, tripId, ["1B"]);
    await consumeLatest("BookingCreated", (p) => p.bookingRef === bookingA.bookingRef);
    await consumeLatest("BookingCreated", (p) => p.bookingRef === bookingB.bookingRef);

    const unreadOnly = await request(app)
      .get("/api/v1/notifications?unreadOnly=true")
      .set(auth(passengerAToken));
    expect(unreadOnly.body.data.notifications).toHaveLength(2);

    const markedAll = await request(app)
      .post("/api/v1/notifications/read-all")
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({});
    expect(markedAll.status).toBe(200);
    expect(markedAll.body.data.updatedCount).toBe(2);

    const first = (await db.Notification.findOne({}).lean())!;
    const archived = await request(app)
      .delete(`/api/v1/notifications/${first._id.toString()}`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key());
    expect(archived.status).toBe(200);
    const list = await request(app).get("/api/v1/notifications").set(auth(passengerAToken));
    expect(list.body.data.notifications).toHaveLength(1);
  });

  it("publishes realtime messages to the recipient's user room", async () => {
    const published: RealtimeBusMessage[] = [];
    configureNotifications({
      publisher: {
        async publish(message: RealtimeBusMessage) {
          published.push(message);
        },
      },
    });
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingCreated", (p) => p.bookingRef === booking.bookingRef);
    expect(published).toHaveLength(1);
    expect(published[0]!.room).toBe(`user:passenger:${passengerAId}`);
    expect(published[0]!.event).toBe("notification");
    expect(published[0]!.payload.type).toBe("booking_created");
  });
});

describe("payment and confirmation notifications", () => {
  it("notifies payment success in-app and booking confirmation by SMS+email+in-app", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A", "1B"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "success" });
    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.bookingStatus).toBe("confirmed");

    const paymentResult = await consumeLatest(
      "PaymentVerified",
      (p) => p.bookingRef === booking.bookingRef,
    );
    expect(paymentResult.notificationsCreated).toBe(1);
    const confirmResult = await consumeLatest(
      "BookingConfirmed",
      (p) => p.bookingRef === booking.bookingRef,
    );
    expect(confirmResult.jobsCreated).toBe(2);
    expect(confirmResult.notificationsCreated).toBe(1);

    const duplicate = await consumeLatest(
      "BookingConfirmed",
      (p) => p.bookingRef === booking.bookingRef,
    );
    expect(duplicate.jobsCreated).toBe(0);
    expect(duplicate.notificationsCreated).toBe(0);

    await deliverPendingJobs({});
    const sms = mockSmsProvider.messagesTo("+8801711000001");
    const bookingSms = sms.filter((m) => m.body.includes(booking.bookingRef));
    expect(bookingSms.length).toBeGreaterThanOrEqual(1);
    const emails = mockEmailProvider.messagesTo("passenger@example.com");
    expect(emails.some((m) => m.body.includes(booking.bookingRef))).toBe(true);
    expect(emails.find((m) => m.body.includes(booking.bookingRef))!.subject).toBeTruthy();

    const notifications = await db.Notification.find({ recipientId: passengerAId }).lean();
    const types = notifications.map((n) => n.type).sort();
    expect(types).toContain("payment_success");
    expect(types).toContain("booking_confirmed");
    for (const row of notifications) {
      expect(JSON.stringify(row.data)).not.toContain("gatewayTxnId");
    }
  });

  it("notifies payment failure (SMS+email+in-app) from the PaymentFailed event", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    const paid = await payViaApi(passengerAToken, booking.bookingRef);
    await setMockOutcome(booking.bookingRef, { status: "failed" });
    const status = await request(app)
      .get(`/api/v1/payments/${paid.body.data.payment.paymentRef}/status`)
      .set(auth(passengerAToken));
    expect(status.body.data.payment.status).toBe("failed");

    const result = await consumeLatest("PaymentFailed", (p) => p.bookingRef === booking.bookingRef);
    expect(result.jobsCreated).toBe(2);
    await deliverPendingJobs({});
    expect(
      mockSmsProvider.messagesTo("+8801711000001").some((m) => m.body.includes(booking.bookingRef)),
    ).toBe(true);
    const notification = await db.Notification.findOne({ type: "payment_failed" }).lean();
    expect(notification).toBeTruthy();
  });
});

describe("cancellation, refund and trip-change notifications", () => {
  it("notifies cancellation and refund completion", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await db.Booking.updateOne(
      { bookingRef: booking.bookingRef },
      { $set: { cancellationPolicySnapshot: { tiers: [{ hoursBefore: 48, deductionBps: 0 }] } } },
    );
    const cancelled = await request(app)
      .post(`/api/v1/bookings/${booking.bookingRef}/cancel`)
      .set(auth(passengerAToken))
      .set("Idempotency-Key", key())
      .send({ reason: "change_of_plan" });
    expect(cancelled.status).toBe(201);

    await consumeLatest("BookingCancelled", (p) => p.bookingRef === booking.bookingRef);
    const refundResult = await consumeLatest(
      "RefundCompleted",
      (p) => p.bookingRef === booking.bookingRef,
    );
    expect(refundResult.jobsCreated).toBe(2);
    await deliverPendingJobs({});

    const types = (await db.Notification.find({ recipientId: passengerAId }).lean()).map(
      (n) => n.type,
    );
    expect(types).toContain("booking_cancelled");
    expect(types).toContain("refund_completed");
    expect(
      mockSmsProvider.messagesTo("+8801711000001").some((m) => m.body.includes("1200.00")),
    ).toBe(true);
  });

  it("fans trip cancellation out to affected passengers", async () => {
    const tripId = await createOpenTrip(72 * HOUR_MS);
    const bookingA = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await makeConfirmedBooking(passengerBToken, tripId, ["1B"], "+8801711000002");

    const cancelledTrip = await request(app)
      .post(`/api/v1/operators/${operatorId}/trips/${tripId}/cancel`)
      .set(auth(ownerToken))
      .set("Idempotency-Key", key())
      .send({ reason: "vehicle_breakdown" });
    expect(cancelledTrip.status).toBe(200);

    const result = await consumeLatest("TripCancelled", (p) => p.tripId === tripId);
    expect(result.notificationsCreated).toBe(2);
    await deliverPendingJobs({});
    expect(
      mockSmsProvider
        .messagesTo("+8801711000001")
        .some((m) => m.body.includes(bookingA.bookingRef)),
    ).toBe(true);
    expect(mockSmsProvider.messagesTo("+8801711000002").length).toBeGreaterThanOrEqual(1);
    const notifications = await db.Notification.find({ type: "trip_cancelled" }).lean();
    expect(notifications).toHaveLength(2);
  });
});

describe("delivery reliability", () => {
  it("retries failed provider deliveries with backoff until success", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingConfirmed", (p) => p.bookingRef === booking.bookingRef);

    mockSmsProvider.setAlwaysFail(true);
    mockEmailProvider.setAlwaysFail(true);
    const first = await deliverPendingJobs({});
    expect(first.sent).toBe(0);
    expect(first.failed).toBeGreaterThanOrEqual(1);
    const failedJob = await db.NotificationJob.findOne({ channel: "sms" }).lean();
    expect(failedJob!.status).toBe("failed");
    expect(failedJob!.attempts).toBe(1);
    expect(failedJob!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    const tooEarly = await deliverPendingJobs({});
    expect(tooEarly.scanned).toBe(0);

    mockSmsProvider.setAlwaysFail(false);
    mockEmailProvider.setAlwaysFail(false);
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const retried = await deliverPendingJobs({ now: future });
    expect(retried.sent).toBeGreaterThanOrEqual(2);
    const sentJob = await db.NotificationJob.findOne({ channel: "sms" }).lean();
    expect(sentJob!.status).toBe("sent");
    expect(sentJob!.attempts).toBe(2);
    const deliveries = await db.NotificationDelivery.find({ jobId: sentJob!._id }).lean();
    expect(deliveries.map((d) => d.status).sort()).toEqual(["accepted", "failed"]);
  });

  it("fails over to the next provider in the chain", async () => {
    const failing = new MockNotificationProvider("mock-a", "sms");
    failing.setAlwaysFail(true);
    const healthy = new MockNotificationProvider("mock-b", "sms");
    configureNotifications({ smsProviders: [failing, healthy] });

    const tripId = await createOpenTrip();
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingConfirmed", (p) => p.bookingRef === booking.bookingRef);
    const delivered = await deliverPendingJobs({});
    expect(delivered.sent).toBeGreaterThanOrEqual(1);

    const smsJob = await db.NotificationJob.findOne({ channel: "sms" }).lean();
    expect(smsJob!.status).toBe("sent");
    expect(smsJob!.provider).toBe("mock-b");
    const deliveries = await db.NotificationDelivery.find({ jobId: smsJob!._id })
      .sort({ createdAt: 1 })
      .lean();
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]!.provider).toBe("mock-a");
    expect(deliveries[0]!.status).toBe("failed");
    expect(deliveries[1]!.provider).toBe("mock-b");
    expect(deliveries[1]!.status).toBe("accepted");
    expect(healthy.sent).toHaveLength(1);
  });

  it("creates exactly one set of jobs under parallel duplicate event handling", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    const event = await db.OutboxEvent.findOne({
      type: "BookingConfirmed",
      "payload.bookingRef": booking.bookingRef,
    }).lean();
    expect(event).toBeTruthy();

    const results = await Promise.all(Array.from({ length: 5 }, () => consumeEvent(event!)));
    const totalJobs = results.reduce((sum, r) => sum + r.jobsCreated, 0);
    expect(totalJobs).toBe(2);
    expect(await db.NotificationJob.countDocuments({ refType: "booking" })).toBe(2);
    expect(await db.Notification.countDocuments({ type: "booking_confirmed" })).toBe(1);
  });

  it("sends each job exactly once under concurrent delivery sweeps", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingConfirmed", (p) => p.bookingRef === booking.bookingRef);

    await Promise.all([deliverPendingJobs({}), deliverPendingJobs({}), deliverPendingJobs({})]);
    const smsJob = await db.NotificationJob.findOne({ channel: "sms" }).lean();
    expect(smsJob!.status).toBe("sent");
    expect(mockSmsProvider.messagesTo("+8801711000001")).toHaveLength(1);
  });

  it("dead-letters expired OTP jobs without sending and redacts the code", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const result = await handleNotificationEvent({
      eventId: new db.mongoose.Types.ObjectId().toString(),
      type: "PassengerOtpRequested",
      tenantId: null,
      payload: { mobile: "+8801711000098", code: "123456", expiresAt: past },
    });
    expect(result.jobsCreated).toBe(1);

    const delivered = await deliverPendingJobs({});
    expect(delivered.dead).toBeGreaterThanOrEqual(1);
    expect(delivered.sent).toBe(0);
    expect(mockSmsProvider.messagesTo("+8801711000098")).toHaveLength(0);
    const job = await db.NotificationJob.findOne({ to: "+8801711000098" }).lean();
    expect(job!.status).toBe("dead");
    expect(job!.lastError).toBe("TEMPLATE_VARS_EXPIRED");
    expect((job!.vars as Record<string, unknown>)["code"]).toBeUndefined();
  });

  it("emails staff password-reset codes and redacts the token after sending", async () => {
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const result = await handleNotificationEvent({
      eventId: new db.mongoose.Types.ObjectId().toString(),
      type: "StaffPasswordResetRequested",
      tenantId: operatorId,
      payload: {
        userId: objectId(),
        email: "staff@example.com",
        token: "reset-token-123",
        expiresAt,
      },
    });
    expect(result.jobsCreated).toBe(1);

    await deliverPendingJobs({});
    const emails = mockEmailProvider.messagesTo("staff@example.com");
    expect(emails).toHaveLength(1);
    expect(emails[0]!.body).toContain("reset-token-123");
    const job = await db.NotificationJob.findOne({ templateKey: "password_reset_link" }).lean();
    expect(job!.status).toBe("sent");
    expect((job!.vars as Record<string, unknown>)["token"]).toBeUndefined();
  });

  it("dead-letters jobs after the attempt cap", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeConfirmedBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingConfirmed", (p) => p.bookingRef === booking.bookingRef);
    mockSmsProvider.setAlwaysFail(true);
    await db.NotificationJob.updateMany(
      { channel: "sms" },
      { $set: { attempts: 4, nextAttemptAt: new Date() } },
    );

    const delivered = await deliverPendingJobs({});
    expect(delivered.dead).toBeGreaterThanOrEqual(1);
    const job = await db.NotificationJob.findOne({ channel: "sms" }).lean();
    expect(job!.status).toBe("dead");
    expect(job!.attempts).toBe(5);
  });
});

describe("departure reminders", () => {
  it("schedules 24h and 3h reminders exactly once per booking", async () => {
    const trip24 = await createOpenTrip(24 * HOUR_MS - 5 * 60_000);
    const booking24 = await makeConfirmedBooking(passengerAToken, trip24, ["1A"]);
    const first = await scheduleDepartureReminders({});
    expect(first.jobsCreated).toBeGreaterThanOrEqual(1);
    const again = await scheduleDepartureReminders({});
    expect(again.jobsCreated).toBe(0);
    expect(again.notificationsCreated).toBe(0);
    const jobs24 = await db.NotificationJob.find({ templateKey: "departure_reminder_24h" }).lean();
    expect(jobs24).toHaveLength(1);

    const trip3 = await createOpenTrip(3 * HOUR_MS - 5 * 60_000);
    const booking3 = await makeConfirmedBooking(passengerAToken, trip3, ["1B"]);
    expect(booking3.bookingRef).toBeTruthy();
    await scheduleDepartureReminders({});
    const jobs3 = await db.NotificationJob.find({ templateKey: "departure_reminder_3h" }).lean();
    expect(jobs3).toHaveLength(1);

    await deliverPendingJobs({});
    const sms = mockSmsProvider.messagesTo("+8801711000001");
    expect(
      sms.some((m) => m.body.includes(booking24.bookingRef) && m.body.includes("Arambagh Counter")),
    ).toBe(true);
  });
});

describe("realtime Socket.IO authorization and delivery", () => {
  let realtimePort: number;
  let busPublish: (message: RealtimeBusMessage) => void;
  let closeRealtime: () => Promise<void>;
  const sockets: Socket[] = [];

  function mintToken(
    subject: string,
    typ: "passenger" | "staff",
    roleKeys: string[],
    tenantId: string | null,
  ): string {
    return jwt.sign(
      { typ, roleKeys, tenantId, branchId: null, sid: randomUUID() },
      testPrivateKey,
      {
        algorithm: "RS256",
        issuer: "btp-api",
        audience: typ === "staff" ? "staff" : "pax",
        subject,
        jwtid: randomUUID(),
        expiresIn: "15m",
      },
    );
  }

  function connect(token?: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = ioClient(`http://127.0.0.1:${realtimePort}/rt`, {
        auth: token ? { token } : {},
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
      });
      sockets.push(socket);
      socket.on("connect", () => resolve(socket));
      socket.on("connect_error", (error) => reject(error));
    });
  }

  function waitForEvent(
    socket: Socket,
    event: string,
    timeoutMs = 2_000,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${event}`)),
        timeoutMs,
      );
      socket.once(event, (payload: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  beforeAll(async () => {
    const server = createRealtimeServer({
      publicKeyPem: testPublicKey,
      issuer: "btp-api",
      audienceStaff: "staff",
      audiencePassenger: "pax",
      corsOrigins: ["http://localhost:3000"],
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      busSubscribe: (handler) => {
        busPublish = handler;
      },
    });
    closeRealtime = server.close;
    await server.listen(0);
    const address = server.httpServer.address();
    realtimePort = typeof address === "object" && address ? address.port : 0;
    expect(realtimePort).toBeGreaterThan(0);
  }, 60_000);

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await closeRealtime();
  });

  it("rejects unauthenticated connections", async () => {
    await expect(connect()).rejects.toBeTruthy();
    await expect(connect("not-a-real-token")).rejects.toBeTruthy();
  });

  it("delivers only to the authenticated user's room", async () => {
    const socketA = await connect(mintToken(passengerAId, "passenger", ["passenger"], null));
    const socketB = await connect(mintToken(passengerBId, "passenger", ["passenger"], null));

    const receivedA = waitForEvent(socketA, "notification");
    busPublish({
      room: `user:passenger:${passengerAId}`,
      event: "notification",
      payload: { type: "booking_confirmed", body: "for-a-only" },
    });
    const payload = await receivedA;
    expect(payload.body).toBe("for-a-only");

    let bReceived = false;
    socketB.once("notification", () => {
      bReceived = true;
    });
    busPublish({
      room: `user:passenger:${passengerAId}`,
      event: "notification",
      payload: { type: "booking_confirmed", body: "for-a-again" },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(bReceived).toBe(false);
  });

  it("refuses joining another user's room and gates tenant rooms by claims", async () => {
    const passenger = await connect(mintToken(passengerAId, "passenger", ["passenger"], null));
    const foreignJoinError = waitForEvent(passenger, "error");
    passenger.emit("join:user", passengerBId);
    expect(((await foreignJoinError) as { code: string }).code).toBe("AUTHZ_FORBIDDEN");

    const tenantJoinError = waitForEvent(passenger, "error");
    passenger.emit("join:tenant", operatorId);
    expect(((await tenantJoinError) as { code: string }).code).toBe("AUTHZ_FORBIDDEN");

    const owner = await connect(mintToken(objectId(), "staff", ["owner"], operatorId));
    const tenantReceived = waitForEvent(owner, "notification");
    busPublish({
      room: `tenant:${operatorId}`,
      event: "notification",
      payload: { type: "trip_cancelled", tripId: "t1" },
    });
    expect((await tenantReceived).type).toBe("trip_cancelled");
  });

  it("disconnects sockets whose session is revoked", async () => {
    let sessionActive = true;
    const revokingServer = createRealtimeServer({
      publicKeyPem: testPublicKey,
      issuer: "btp-api",
      audienceStaff: "staff",
      audiencePassenger: "pax",
      corsOrigins: ["http://localhost:3000"],
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      verifySession: async () => sessionActive,
      revocationCheckIntervalMs: 150,
    });
    await revokingServer.listen(0);
    const address = revokingServer.httpServer.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const socket = ioClient(`http://127.0.0.1:${port}/rt`, {
      auth: { token: mintToken(passengerAId, "passenger", ["passenger"], null) },
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.on("connect", () => resolve());
      socket.on("connect_error", (error) => reject(error));
    });
    expect(socket.connected).toBe(true);

    const disconnected = new Promise<void>((resolve) => socket.once("disconnect", () => resolve()));
    sessionActive = false;
    await Promise.race([
      disconnected,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("socket was not disconnected")), 3_000),
      ),
    ]);
    await revokingServer.close();
  });

  it("does not auto-join branch-scoped staff to the tenant room", async () => {
    const counter = await connect(mintToken(objectId(), "staff", ["counter_staff"], operatorId));
    let received = false;
    counter.once("notification", () => {
      received = true;
    });
    busPublish({
      room: `tenant:${operatorId}`,
      event: "notification",
      payload: { type: "trip_cancelled", tripId: "t1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received).toBe(false);
  });

  it("persists notifications across disconnects (refetch on reconnect)", async () => {
    const tripId = await createOpenTrip();
    const booking = await makeBooking(passengerAToken, tripId, ["1A"]);
    await consumeLatest("BookingCreated", (p) => p.bookingRef === booking.bookingRef);

    const first = await connect(mintToken(passengerAId, "passenger", ["passenger"], null));
    first.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const second = await connect(mintToken(passengerAId, "passenger", ["passenger"], null));
    const list = await request(app).get("/api/v1/notifications").set(auth(passengerAToken));
    expect(
      list.body.data.notifications.some((n: { body: string }) =>
        n.body.includes(booking.bookingRef),
      ),
    ).toBe(true);
    second.disconnect();
  });
});
