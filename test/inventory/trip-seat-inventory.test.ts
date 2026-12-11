import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryReplSet;
let db: DbModule;
let app: Express;

let operatorAId: string;
let operatorBId: string;
let routeAId: string;
let routeBId: string;
let busA1Id: string;
let busA2Id: string;
let busBId: string;
let layoutA1Id: string;
let layoutA2Id: string;
let layoutBId: string;
let ownerAToken: string;
let ownerBToken: string;
let supportToken: string;
let counterToken: string;
let branchManagerToken: string;

const PASSWORD = "StrongPassword123";

function key(): string {
  return randomUUID();
}

function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

async function login(identifier: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/staff/login")
    .send({ identifier, password: PASSWORD });
  expect(response.status).toBe(200);
  return response.body.data.accessToken as string;
}

async function createUser(
  tenantId: string | null,
  roleKeys: string[],
  options: { kind?: "staff" | "platform"; branchId?: string | null } = {},
) {
  return db.User.create({
    tenantId,
    kind: options.kind ?? "staff",
    email: `${roleKeys[0]}-${Math.random().toString(36).slice(2)}@example.com`,
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys,
    status: "active",
    primaryOwner: roleKeys.includes("owner"),
    branchId: options.branchId ?? null,
  });
}

interface LayoutInput {
  seats: Array<{
    key: string;
    seatType: "window" | "aisle" | "upper" | "lower";
    row: number;
    col: number;
  }>;
  rows: number;
  cols: number;
  aisleAfterCol?: number | null;
}

async function createLayout(tenantId: string, name: string, input: LayoutInput): Promise<string> {
  const layout = await db.SeatLayout.create({ tenantId, name, currentVersion: 1 });
  const cells = input.seats.map((seat) => ({
    key: seat.key,
    row: seat.row,
    col: seat.col,
    kind: "seat" as const,
    seatType: seat.seatType,
    attributes: [] as string[],
  }));
  const version = await db.SeatLayoutVersion.create({
    tenantId,
    layoutId: layout._id,
    version: 1,
    grid: { rows: input.rows, cols: input.cols, aisleAfterCol: input.aisleAfterCol ?? null },
    cells,
    seatKeys: input.seats.map((seat) => seat.key),
  });
  return version._id.toString();
}

async function createLayoutWithNullSeatType(tenantId: string, name: string): Promise<string> {
  const layout = await db.SeatLayout.create({ tenantId, name, currentVersion: 1 });
  const version = await db.SeatLayoutVersion.create({
    tenantId,
    layoutId: layout._id,
    version: 1,
    grid: { rows: 1, cols: 1, aisleAfterCol: null },
    cells: [{ key: "1A", row: 1, col: 1, kind: "seat", seatType: null, attributes: [] }],
    seatKeys: ["1A"],
  });
  return version._id.toString();
}

function objectId(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

async function createRoute(tenantId: string, name: string): Promise<string> {
  const origin = objectId();
  const destination = objectId();
  const route = await db.Route.create({
    tenantId,
    name,
    originLocationId: origin,
    destinationLocationId: destination,
    durationMin: 120,
    stops: [
      { seq: 0, locationId: origin, offsetMin: 0, canBoard: true, canDrop: false },
      { seq: 1, locationId: destination, offsetMin: 120, canBoard: false, canDrop: true },
    ],
  });
  return route._id.toString();
}

async function createBus(tenantId: string, registrationNo: string, layoutVersionId: string) {
  const bus = await db.Bus.create({
    tenantId,
    registrationNo,
    make: "Hino",
    model: "AK",
    busType: "ac",
    layoutVersionId,
  });
  return bus._id.toString();
}

function departureIn(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

interface DirectTripInput {
  tenantId: string;
  busId: string;
  routeId: string;
  layoutVersionId: string;
  seatKeys: string[];
  status?: "draft" | "open";
}

async function createDirectTrip(input: DirectTripInput) {
  const departureAtUtc = departureIn(24);
  const arrivalAtUtc = new Date(departureAtUtc.getTime() + 2 * 60 * 60 * 1000);
  return db.Trip.create({
    tenantId: input.tenantId,
    routeId: input.routeId,
    busId: input.busId,
    layoutVersionId: input.layoutVersionId,
    departureAtUtc,
    arrivalAtUtc,
    status: input.status ?? "draft",
    salesOpenAt: new Date(Date.now() - 60_000),
    onlineSalesCutoffAt: new Date(departureAtUtc.getTime() - 15 * 60_000),
    seatCount: input.seatKeys.length,
    seatKeysSnapshot: input.seatKeys,
    stops: [
      {
        seq: 0,
        locationId: objectId(),
        atUtc: departureAtUtc,
        canBoard: true,
        canDrop: false,
      },
      {
        seq: 1,
        locationId: objectId(),
        atUtc: arrivalAtUtc,
        canBoard: false,
        canDrop: true,
      },
    ],
    counters: { available: input.seatKeys.length, locked: 0, sold: 0, blocked: 0 },
  });
}

async function createTripViaApi(tenantId: string, token: string, busId: string, routeId: string) {
  const response = await request(app)
    .post(`/api/v1/operators/${tenantId}/trips`)
    .set(auth(token))
    .set("Idempotency-Key", key())
    .send({ routeId, busId, departureAt: departureIn(24).toISOString() });
  expect(response.status).toBe(201);
  return response.body.data.trip as { id: string; seatCount: number };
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
    db.Operator.deleteMany({}),
    db.Bus.deleteMany({}),
    db.Route.deleteMany({}),
    db.Trip.deleteMany({}),
    db.TripSeat.deleteMany({}),
    db.SeatLayout.deleteMany({}),
    db.SeatLayoutVersion.deleteMany({}),
    db.OutboxEvent.deleteMany({}),
    db.IdempotencyRecord.deleteMany({}),
  ]);

  const operatorA = await db.Operator.create({
    slug: "operator-a",
    name: { bn: "অপারেটর এ", en: "Operator A" },
    status: "active",
  });
  const operatorB = await db.Operator.create({
    slug: "operator-b",
    name: { bn: "অপারেটর বি", en: "Operator B" },
    status: "active",
  });
  operatorAId = operatorA._id.toString();
  operatorBId = operatorB._id.toString();

  layoutA1Id = await createLayout(operatorAId, "A1-four-seat", {
    rows: 2,
    cols: 2,
    seats: [
      { key: "1A", seatType: "window", row: 1, col: 1 },
      { key: "1B", seatType: "aisle", row: 1, col: 2 },
      { key: "2A", seatType: "upper", row: 2, col: 1 },
      { key: "2B", seatType: "lower", row: 2, col: 2 },
    ],
  });
  layoutA2Id = await createLayout(operatorAId, "A2-three-seat", {
    rows: 2,
    cols: 2,
    seats: [
      { key: "1A", seatType: "window", row: 1, col: 1 },
      { key: "1B", seatType: "window", row: 1, col: 2 },
      { key: "2A", seatType: "aisle", row: 2, col: 1 },
    ],
  });
  layoutBId = await createLayout(operatorBId, "B-two-seat", {
    rows: 1,
    cols: 2,
    seats: [
      { key: "1A", seatType: "window", row: 1, col: 1 },
      { key: "1B", seatType: "aisle", row: 1, col: 2 },
    ],
  });

  routeAId = await createRoute(operatorAId, "Dhaka - Chattogram");
  routeBId = await createRoute(operatorBId, "Sylhet - Dhaka");
  busA1Id = await createBus(operatorAId, "DHAKA-A1", layoutA1Id);
  busA2Id = await createBus(operatorAId, "DHAKA-A2", layoutA2Id);
  busBId = await createBus(operatorBId, "DHAKA-B1", layoutBId);

  const ownerA = await createUser(operatorAId, ["owner"]);
  const ownerB = await createUser(operatorBId, ["owner"]);
  const support = await createUser(null, ["support"], { kind: "platform" });
  const counter = await createUser(operatorAId, ["counter_staff"], { branchId: objectId() });
  const branchManager = await createUser(operatorAId, ["branch_manager"], {
    branchId: objectId(),
  });

  [ownerAToken, ownerBToken, supportToken, counterToken, branchManagerToken] = await Promise.all([
    login(ownerA.email),
    login(ownerB.email),
    login(support.email),
    login(counter.email),
    login(branchManager.email),
  ]);
}, 90_000);

describe("trip seat inventory generation", () => {
  it("generates one seat per layout seat with types and positions on trip creation", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const map = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seatmap`)
      .set(auth(ownerAToken));

    expect(map.status).toBe(200);
    expect(map.body.data.trip.seatCount).toBe(4);
    expect(map.body.data.layout.rows).toBe(2);
    expect(map.body.data.layout.cells).toHaveLength(4);
    expect(map.body.data.summary).toEqual({
      total: 4,
      available: 4,
      held: 0,
      sold: 0,
      blocked: 0,
    });

    const seats = map.body.data.seats as Array<{
      seatKey: string;
      seatType: string;
      state: string;
      position: { row: number; col: number };
    }>;
    expect(seats.map((seat) => seat.seatKey).sort()).toEqual(["1A", "1B", "2A", "2B"]);
    expect(seats.find((seat) => seat.seatKey === "1A")).toMatchObject({
      seatType: "window",
      state: "available",
      position: { row: 1, col: 1 },
    });
    expect(seats.find((seat) => seat.seatKey === "2A")?.seatType).toBe("upper");
    expect(seats.find((seat) => seat.seatKey === "2B")?.seatType).toBe("lower");

    expect(await db.TripSeat.countDocuments({ tripId: trip.id })).toBe(4);
  });

  it("supports a different layout and exposes the map publicly without internal fields", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA2Id, routeAId);

    const publicMap = await request(app).get(`/api/v1/trips/${trip.id}/seatmap`);
    expect(publicMap.status).toBe(200);
    expect(publicMap.body.data.trip.seatCount).toBe(3);
    expect(publicMap.body.data.seats).toHaveLength(3);

    const seat = publicMap.body.data.seats[0] as Record<string, unknown>;
    expect(seat).toHaveProperty("seatKey");
    expect(seat).toHaveProperty("state");
    expect(seat).not.toHaveProperty("version");
    expect(seat).not.toHaveProperty("blockReason");
    expect(seat).not.toHaveProperty("bookingId");
    expect(seat).not.toHaveProperty("holdId");
  });

  it("prevents duplicate seat documents via the unique trip and seat key index", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);
    const existing = await db.TripSeat.findOne({ tripId: trip.id }).lean();

    await expect(
      db.TripSeat.create({
        tenantId: operatorAId,
        tripId: trip.id,
        seatKey: existing!.seatKey,
        seatType: existing!.seatType,
      }),
    ).rejects.toMatchObject({ code: 11000 });

    expect(await db.TripSeat.countDocuments({ tripId: trip.id })).toBe(4);
  });
});

describe("trip inventory initialization", () => {
  it("is idempotent when inventory already exists", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip.id}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());

    expect(response.status).toBe(200);
    expect(response.body.data.inventory.created).toBe(false);
    expect(response.body.data.inventory.total).toBe(4);
    expect(await db.TripSeat.countDocuments({ tripId: trip.id })).toBe(4);
  });

  it("initializes a trip that was created without inventory", async () => {
    const trip = await createDirectTrip({
      tenantId: operatorAId,
      busId: busA1Id,
      routeId: routeAId,
      layoutVersionId: layoutA1Id,
      seatKeys: ["1A", "1B", "2A", "2B"],
    });

    expect(await db.TripSeat.countDocuments({ tripId: trip._id })).toBe(0);

    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip._id.toString()}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());

    expect(response.status).toBe(201);
    expect(response.body.data.inventory.created).toBe(true);
    expect(await db.TripSeat.countDocuments({ tripId: trip._id })).toBe(4);
  });

  it("refuses a partial inventory instead of silently regenerating it", async () => {
    const trip = await createDirectTrip({
      tenantId: operatorAId,
      busId: busA1Id,
      routeId: routeAId,
      layoutVersionId: layoutA1Id,
      seatKeys: ["1A", "1B", "2A", "2B"],
    });
    await db.TripSeat.create({
      tenantId: operatorAId,
      tripId: trip._id,
      seatKey: "1A",
      seatType: "window",
    });

    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip._id.toString()}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("CONFLICT_INVENTORY_PARTIAL");
    expect(await db.TripSeat.countDocuments({ tripId: trip._id })).toBe(1);
  });

  it("rejects missing and invalid layouts", async () => {
    const missing = await createDirectTrip({
      tenantId: operatorAId,
      busId: busA1Id,
      routeId: routeAId,
      layoutVersionId: objectId(),
      seatKeys: ["1A"],
    });

    const missingResponse = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${missing._id.toString()}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());
    expect(missingResponse.status).toBe(404);
    expect(missingResponse.body.error.code).toBe("NF_LAYOUT");

    const invalidLayoutId = await createLayoutWithNullSeatType(operatorAId, "A-null-type");
    const invalid = await createDirectTrip({
      tenantId: operatorAId,
      busId: busA1Id,
      routeId: routeAId,
      layoutVersionId: invalidLayoutId,
      seatKeys: ["1A"],
    });

    const invalidResponse = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${invalid._id.toString()}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());
    expect(invalidResponse.status).toBe(422);
    expect(invalidResponse.body.error.code).toBe("VAL_TRIP_SEAT_LAYOUT");
    expect(await db.TripSeat.countDocuments({ tripId: invalid._id })).toBe(0);
  });

  it("requires an idempotency key for initialization", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);
    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip.id}/inventory/initialize`)
      .set(auth(ownerAToken));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
});

describe("seat map reads and availability", () => {
  it("filters available seats and returns individual seat details", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const blocked = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1B`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked", blockReason: "crew" });
    expect(blocked.status).toBe(200);
    expect(blocked.body.data.seat.state).toBe("blocked");
    expect(blocked.body.data.seat.blockReason).toBe("crew");

    const available = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/available`)
      .set(auth(ownerAToken));
    expect(available.status).toBe(200);
    expect(available.body.data.seats).toHaveLength(3);
    expect(
      available.body.data.seats.map((seat: { seatKey: string }) => seat.seatKey),
    ).not.toContain("1B");
    expect(available.body.data.summary).toEqual({ total: 4, available: 3 });

    const detail = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1B`)
      .set(auth(ownerAToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.seat).toMatchObject({
      seatKey: "1B",
      seatType: "aisle",
      state: "blocked",
      blockReason: "crew",
    });

    const publicAvailable = await request(app).get(
      `/api/v1/trips/${trip.id}/seats/available?seatType=window`,
    );
    expect(publicAvailable.status).toBe(200);
    expect(publicAvailable.body.data.seats).toHaveLength(1);
    expect(publicAvailable.body.data.seats[0].seatKey).toBe("1A");
  });

  it("unblocks a seat and keeps seat details available publicly", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/2A`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked", blockReason: "maintenance" });

    const unblocked = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/2A`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "available" });
    expect(unblocked.status).toBe(200);
    expect(unblocked.body.data.seat.state).toBe("available");
    expect(unblocked.body.data.seat.blockReason).toBeNull();

    const publicDetail = await request(app).get(`/api/v1/trips/${trip.id}/seats/2A`);
    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body.data.seat.state).toBe("available");
  });

  it("requires a block reason and an idempotency key", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const noReason = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1A`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked" });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe("VAL_SCHEMA");

    const noKey = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1A`)
      .set(auth(ownerAToken))
      .send({ status: "blocked", blockReason: "vip" });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("never releases a seat that is held or sold", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    await db.TripSeat.updateOne(
      { tripId: trip.id, seatKey: "1A" },
      {
        $set: {
          status: "held",
          holdId: new db.mongoose.Types.ObjectId(),
          holdExpiresAt: new Date(Date.now() + 5 * 60_000),
        },
      },
    );

    const held = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1A`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "available" });
    expect(held.status).toBe(409);
    expect(held.body.error.code).toBe("CONFLICT_SEAT_NOT_ADJUSTABLE");

    await db.TripSeat.updateOne(
      { tripId: trip.id, seatKey: "1B" },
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

    const sold = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1B`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ status: "available" });
    expect(sold.status).toBe(409);
    expect(sold.body.error.code).toBe("CONFLICT_SEAT_NOT_ADJUSTABLE");
  });
});

describe("authorization and tenant isolation", () => {
  it("allows owners and read-only platform roles to read, but only owners to change seats", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const supportRead = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/inventory`)
      .set(auth(supportToken));
    expect(supportRead.status).toBe(200);

    const supportWrite = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1A`)
      .set(auth(supportToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked", blockReason: "vip" });
    expect(supportWrite.status).toBe(403);

    const counterRead = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/available`)
      .set(auth(counterToken));
    expect(counterRead.status).toBe(200);

    const branchWrite = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seats/1A`)
      .set(auth(branchManagerToken))
      .set("Idempotency-Key", key())
      .send({ status: "blocked", blockReason: "vip" });
    expect(branchWrite.status).toBe(403);
  });

  it("returns 404 when another operator tries to read inventory", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);

    const response = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${trip.id}/seatmap`)
      .set(auth(ownerBToken));
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NF_OPERATOR");

    const ownTrip = await createTripViaApi(operatorBId, ownerBToken, busBId, routeBId);
    const ownMap = await request(app)
      .get(`/api/v1/operators/${operatorBId}/trips/${ownTrip.id}/seatmap`)
      .set(auth(ownerBToken));
    expect(ownMap.status).toBe(200);
    expect(ownMap.body.data.seats).toHaveLength(2);
  });
});

describe("trip changes and cancellation", () => {
  it("regenerates inventory when a draft trip changes bus layout", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);
    expect(await db.TripSeat.countDocuments({ tripId: trip.id })).toBe(4);

    const updated = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ busId: busA2Id });
    expect(updated.status).toBe(200);
    expect(updated.body.data.trip.seatCount).toBe(3);

    const seats = await db.TripSeat.find({ tripId: trip.id }).lean();
    expect(seats.map((seat) => seat.seatKey).sort()).toEqual(["1A", "1B", "2A"]);
    const seat = await db.TripSeat.findOne({ tripId: trip.id, seatKey: "1B" }).lean();
    expect(seat?.seatType).toBe("window");
  });

  it("refuses to regenerate inventory while seats are held, sold or blocked", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);
    await db.TripSeat.updateOne(
      { tripId: trip.id, seatKey: "2B" },
      { $set: { status: "blocked", blockReason: "crew" } },
    );

    const response = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${trip.id}`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ busId: busA2Id });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("CONFLICT_INVENTORY_IN_USE");
    const unchangedTrip = await db.Trip.findById(trip.id).lean();
    expect(unchangedTrip?.busId.toString()).toBe(busA1Id);
    expect(await db.TripSeat.countDocuments({ tripId: trip.id })).toBe(4);
  });

  it("releases held seats and freezes initialization when a trip is cancelled", async () => {
    const trip = await createTripViaApi(operatorAId, ownerAToken, busA1Id, routeAId);
    await db.TripSeat.updateOne(
      { tripId: trip.id, seatKey: "1A" },
      {
        $set: {
          status: "held",
          holdId: new db.mongoose.Types.ObjectId(),
          holdExpiresAt: new Date(Date.now() + 5 * 60_000),
        },
      },
    );

    const cancelled = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip.id}/cancel`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key())
      .send({ reason: "vehicle breakdown" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.trip.status).toBe("cancelled");

    const held = await db.TripSeat.findOne({ tripId: trip.id, seatKey: "1A" }).lean();
    expect(held?.status).toBe("available");
    expect(held?.holdId).toBeNull();

    const init = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${trip.id}/inventory/initialize`)
      .set(auth(ownerAToken))
      .set("Idempotency-Key", key());
    expect(init.status).toBe(409);
    expect(init.body.error.code).toBe("CONFLICT_INVENTORY_FROZEN");

    const map = await request(app).get(`/api/v1/trips/${trip.id}/seatmap`);
    expect(map.status).toBe(200);
  });
});
