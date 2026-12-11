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
let layoutAId: string;
let layoutBId: string;
let ownerAToken: string;
let ownerBToken: string;
let superToken: string;

const PASSWORD = "StrongPassword123";

function key(): string {
  return randomUUID();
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
  kind: "staff" | "platform" = "staff",
) {
  return db.User.create({
    tenantId,
    kind,
    email: `${roleKeys[0]}-${Math.random().toString(36).slice(2)}@example.com`,
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys,
    status: "active",
    primaryOwner: roleKeys.includes("owner"),
    branchId: null,
  });
}

async function createLayout(tenantId: string, name: string, seatKeys: string[]): Promise<string> {
  const layout = await db.SeatLayout.create({ tenantId, name, currentVersion: 1 });
  const cells = seatKeys.map((seatKey, index) => ({
    key: seatKey,
    row: Math.floor(index / 2) + 1,
    col: (index % 2) + 1,
    kind: "seat" as const,
    seatType: "window" as const,
    attributes: [],
  }));
  const version = await db.SeatLayoutVersion.create({
    tenantId,
    layoutId: layout._id,
    version: 1,
    grid: { rows: Math.ceil(seatKeys.length / 2), cols: 2, aisleAfterCol: null },
    cells,
    seatKeys,
  });
  return version._id.toString();
}

function locationId(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

function routePayload() {
  const origin = locationId();
  const middle = locationId();
  const destination = locationId();
  return {
    name: "Dhaka - Chattogram",
    originLocationId: origin,
    destinationLocationId: destination,
    distanceKm: 250,
    durationMin: 120,
    stops: [
      { seq: 0, locationId: origin, offsetMin: 0, canBoard: true, canDrop: false },
      { seq: 1, locationId: middle, offsetMin: 60, canBoard: true, canDrop: true },
      { seq: 2, locationId: destination, offsetMin: 120, canBoard: false, canDrop: true },
    ],
  };
}

function departureIn(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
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
  layoutAId = await createLayout(operatorAId, "A-40", ["1A", "1B", "2A", "2B"]);
  layoutBId = await createLayout(operatorBId, "B-40", ["1A", "1B"]);

  await createUser(operatorAId, ["owner"]);
  await createUser(operatorBId, ["owner"]);
  await createUser(null, ["super_admin"], "platform");

  const users = await db.User.find({}).lean();
  const ownerA = users.find((user) => user.tenantId?.toString() === operatorAId);
  const ownerB = users.find((user) => user.tenantId?.toString() === operatorBId);
  const superAdmin = users.find((user) => user.kind === "platform");
  if (!ownerA || !ownerB || !superAdmin) throw new Error("seed users missing");

  [ownerAToken, ownerBToken, superToken] = await Promise.all([
    login(ownerA.email),
    login(ownerB.email),
    login(superAdmin.email),
  ]);
}, 60_000);

describe("operator management", () => {
  it("creates, updates, activates an operator and reports a dashboard", async () => {
    const created = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key())
      .send({ slug: "new-operator", name: { bn: "নতুন", en: "New Operator" } });

    expect(created.status).toBe(201);
    expect(created.body.data.operator.status).toBe("sandbox");
    const operatorId = created.body.data.operator.id as string;

    const updated = await request(app)
      .patch(`/api/v1/operators/${operatorId}`)
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key())
      .send({ settings: { bookingWindowDays: 3 } });

    expect(updated.status).toBe(200);
    expect(updated.body.data.operator.settings.bookingWindowDays).toBe(3);

    const activated = await request(app)
      .patch(`/api/v1/operators/${operatorId}/status`)
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "active" });

    expect(activated.status).toBe(200);
    expect(activated.body.data.operator.status).toBe("active");
    expect(activated.body.data.operator.activatedAt).toEqual(expect.any(String));

    const dashboard = await request(app)
      .get(`/api/v1/operators/${operatorId}/dashboard`)
      .set("Authorization", `Bearer ${superToken}`);

    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.dashboard.operator.id).toBe(operatorId);
    expect(dashboard.body.data.dashboard.fleet.total).toBe(0);

    const event = await db.OutboxEvent.findOne({ type: "OperatorCreated" }).lean();
    expect(event).not.toBeNull();
  });

  it("blocks tenant owners and read-only platform roles from creating operators", async () => {
    const ownerAttempt = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ slug: "forbidden-op", name: { bn: "না", en: "No" } });
    expect(ownerAttempt.status).toBe(403);

    await createUser(null, ["platform_admin"], "platform");
    const platformAdmin = await db.User.findOne({ roleKeys: "platform_admin" }).lean();
    const token = await login(platformAdmin!.email);

    const platformAttempt = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${token}`)
      .set("Idempotency-Key", key())
      .send({ slug: "forbidden-op", name: { bn: "না", en: "No" } });
    expect(platformAttempt.status).toBe(403);
  });

  it("rejects duplicate slugs and enforces tenant isolation on reads", async () => {
    const duplicate = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key())
      .send({ slug: "operator-a", name: { bn: "ডুপ", en: "Duplicate" } });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("CONFLICT_OPERATOR_SLUG");

    const crossTenant = await request(app)
      .get(`/api/v1/operators/${operatorBId}`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(crossTenant.status).toBe(404);
  });

  it("manages tenant staff and protects the primary owner", async () => {
    const created = await request(app)
      .post(`/api/v1/operators/${operatorAId}/staff`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({
        email: "accountant@example.com",
        password: "AccountantPassword123",
        roleKeys: ["accountant"],
      });

    expect(created.status).toBe(201);
    expect(created.body.data.staff.status).toBe("active");
    const userId = created.body.data.staff.id as string;

    const list = await request(app)
      .get(`/api/v1/operators/${operatorAId}/staff`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.staff).toHaveLength(2);

    const updated = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/staff/${userId}`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "disabled" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.staff.status).toBe("disabled");

    const owner = await db.User.findOne({ tenantId: operatorAId, primaryOwner: true }).lean();
    const demote = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/staff/${owner!._id.toString()}`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ roleKeys: ["accountant"] });
    expect(demote.status).toBe(409);
    expect(demote.body.error.code).toBe("CONFLICT_PRIMARY_OWNER");
  });
});

describe("bus management", () => {
  async function createBus(payload: Record<string, unknown> = {}) {
    return request(app)
      .post(`/api/v1/operators/${operatorAId}/buses`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({
        registrationNo: "DHAKA-METRO-GA-11-1234",
        make: "Toyota",
        model: "Coaster",
        busType: "ac",
        layoutVersionId: layoutAId,
        ...payload,
      });
  }

  it("creates a bus, derives seats from its layout and supports listing", async () => {
    const created = await createBus();
    expect(created.status).toBe(201);
    expect(created.body.data.bus.seatCount).toBe(4);
    expect(created.body.data.bus.layoutVersionId).toBe(layoutAId);

    const list = await request(app)
      .get(`/api/v1/operators/${operatorAId}/buses?status=active&q=metro`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.buses).toHaveLength(1);
    expect(list.body.data.pagination.total).toBe(1);

    const maintenance = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/buses/${created.body.data.bus.id}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "maintenance" });
    expect(maintenance.status).toBe(200);
    expect(maintenance.body.data.bus.status).toBe("maintenance");
  });

  it("rejects duplicate registrations per tenant but allows them across tenants", async () => {
    expect((await createBus()).status).toBe(201);

    const duplicate = await createBus();
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("CONFLICT_BUS_REGISTRATION");

    const otherTenant = await request(app)
      .post(`/api/v1/operators/${operatorBId}/buses`)
      .set("Authorization", `Bearer ${ownerBToken}`)
      .set("Idempotency-Key", key())
      .send({
        registrationNo: "DHAKA-METRO-GA-11-1234",
        make: "Hino",
        model: "AK",
        busType: "non_ac",
        layoutVersionId: layoutBId,
      });
    expect(otherTenant.status).toBe(201);
  });

  it("enforces tenant isolation, layout existence and idempotency keys", async () => {
    const created = await createBus();
    const busId = created.body.data.bus.id as string;

    const crossTenant = await request(app)
      .get(`/api/v1/operators/${operatorAId}/buses/${busId}`)
      .set("Authorization", `Bearer ${ownerBToken}`);
    expect(crossTenant.status).toBe(404);

    const badLayout = await createBus({
      registrationNo: "DHAKA-METRO-GA-11-9999",
      layoutVersionId: locationId(),
    });
    expect(badLayout.status).toBe(404);
    expect(badLayout.body.error.code).toBe("NF_LAYOUT");

    const missingKey = await request(app)
      .post(`/api/v1/operators/${operatorAId}/buses`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .send({
        registrationNo: "DHAKA-METRO-GA-11-8888",
        make: "Hino",
        model: "AK",
        busType: "non_ac",
        layoutVersionId: layoutAId,
      });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
});

describe("route management", () => {
  it("creates a route with ordered stoppages and updates them", async () => {
    const payload = routePayload();
    const created = await request(app)
      .post(`/api/v1/operators/${operatorAId}/routes`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send(payload);

    expect(created.status).toBe(201);
    expect(created.body.data.route.stopCount).toBe(3);
    const routeId = created.body.data.route.id as string;

    const replacement = payload.stops.map((stop, index) => ({
      ...stop,
      offsetMin: index === 1 ? 90 : stop.offsetMin,
    }));
    const updated = await request(app)
      .put(`/api/v1/operators/${operatorAId}/routes/${routeId}/stops`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ stops: replacement });

    expect(updated.status).toBe(200);
    expect(updated.body.data.route.stops[1].offsetMin).toBe(90);

    const list = await request(app)
      .get(`/api/v1/operators/${operatorAId}/routes?originLocationId=${payload.originLocationId}`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.routes).toHaveLength(1);
  });

  it("rejects inconsistent stoppages and cross-tenant access", async () => {
    const payload = routePayload();
    const inconsistent = {
      ...payload,
      stops: payload.stops.map((stop, index) =>
        index === 0 ? { ...stop, locationId: locationId() } : stop,
      ),
    };
    const rejected = await request(app)
      .post(`/api/v1/operators/${operatorAId}/routes`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send(inconsistent);

    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe("VAL_ROUTE_STOPS");

    const created = await request(app)
      .post(`/api/v1/operators/${operatorAId}/routes`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send(payload);
    const routeId = created.body.data.route.id as string;

    const crossTenant = await request(app)
      .get(`/api/v1/operators/${operatorAId}/routes/${routeId}`)
      .set("Authorization", `Bearer ${ownerBToken}`);
    expect(crossTenant.status).toBe(404);
  });
});

describe("trip management", () => {
  async function createScheduledRoute(): Promise<string> {
    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/routes`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send(routePayload());
    expect(response.status).toBe(201);
    return response.body.data.route.id as string;
  }

  async function createBus(registrationNo = "DHAKA-METRO-GA-11-1234"): Promise<string> {
    const response = await request(app)
      .post(`/api/v1/operators/${operatorAId}/buses`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({
        registrationNo,
        make: "Toyota",
        model: "Coaster",
        busType: "ac",
        layoutVersionId: layoutAId,
      });
    expect(response.status).toBe(201);
    return response.body.data.bus.id as string;
  }

  async function createTrip(routeId: string, busId: string, departureAt: Date) {
    return request(app)
      .post(`/api/v1/operators/${operatorAId}/trips`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ routeId, busId, departureAt: departureAt.toISOString() });
  }

  it("schedules a draft trip with seat snapshot, derived stops and counters", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();
    const departureAt = departureIn(24);

    const created = await createTrip(routeId, busId, departureAt);
    expect(created.status).toBe(201);
    const trip = created.body.data.trip;
    expect(trip.status).toBe("draft");
    expect(trip.seatCount).toBe(4);
    expect(trip.seatKeysSnapshot).toEqual(["1A", "1B", "2A", "2B"]);
    expect(trip.stops).toHaveLength(3);
    expect(new Date(trip.arrivalAtUtc).getTime() - new Date(trip.departureAtUtc).getTime()).toBe(
      120 * 60 * 1000,
    );
    expect(trip.counters.available).toBe(4);

    const list = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips?status=draft&busId=${busId}`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.trips).toHaveLength(1);

    const dashboard = await request(app)
      .get(`/api/v1/operators/${operatorAId}/dashboard`)
      .set("Authorization", `Bearer ${ownerAToken}`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.dashboard.trips.total).toBe(1);
    expect(dashboard.body.data.dashboard.fleet.total).toBe(1);
    expect(dashboard.body.data.dashboard.routes.total).toBe(1);
  });

  it("prevents overlapping trips for the same bus and allows disjoint ones", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();
    const departureAt = departureIn(24);

    expect((await createTrip(routeId, busId, departureAt)).status).toBe(201);

    const overlapping = await createTrip(
      routeId,
      busId,
      new Date(departureAt.getTime() + 30 * 60 * 1000),
    );
    expect(overlapping.status).toBe(409);
    expect(overlapping.body.error.code).toBe("CONFLICT_TRIP_BUS");

    const disjoint = await createTrip(
      routeId,
      busId,
      new Date(departureAt.getTime() + 5 * 60 * 60 * 1000),
    );
    expect(disjoint.status).toBe(201);
  });

  it("validates bus and route availability plus the booking window", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();

    const tooFar = await createTrip(routeId, busId, departureIn(24 * 61));
    expect(tooFar.status).toBe(422);
    expect(tooFar.body.error.code).toBe("VAL_TRIP_BOOKING_WINDOW");

    const past = await createTrip(routeId, busId, departureIn(-2));
    expect(past.status).toBe(422);
    expect(past.body.error.code).toBe("VAL_TRIP_DEPARTURE_PAST");

    await request(app)
      .patch(`/api/v1/operators/${operatorAId}/buses/${busId}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "maintenance" });
    const unavailable = await createTrip(routeId, busId, departureIn(24));
    expect(unavailable.status).toBe(409);
    expect(unavailable.body.error.code).toBe("CONFLICT_BUS_UNAVAILABLE");

    await request(app)
      .patch(`/api/v1/operators/${operatorAId}/routes/${routeId}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "inactive" });
    await request(app)
      .patch(`/api/v1/operators/${operatorAId}/buses/${busId}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "active" });
    const inactiveRoute = await createTrip(routeId, busId, departureIn(24));
    expect(inactiveRoute.status).toBe(409);
    expect(inactiveRoute.body.error.code).toBe("CONFLICT_ROUTE_INACTIVE");
  });

  it("updates only draft trips and enforces status transitions", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();
    const created = await createTrip(routeId, busId, departureIn(24));
    const tripId = created.body.data.trip.id as string;

    const moved = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${tripId}`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ departureAt: departureIn(48).toISOString() });
    expect(moved.status).toBe(200);
    expect(new Date(moved.body.data.trip.arrivalAtUtc).getTime()).toBe(
      new Date(moved.body.data.trip.departureAtUtc).getTime() + 120 * 60 * 1000,
    );

    for (const status of ["open", "sales_closed", "departed", "completed"]) {
      const response = await request(app)
        .patch(`/api/v1/operators/${operatorAId}/trips/${tripId}/status`)
        .set("Authorization", `Bearer ${ownerAToken}`)
        .set("Idempotency-Key", key())
        .send({ status });
      expect(response.status).toBe(200);
      expect(response.body.data.trip.status).toBe(status);
    }

    const invalid = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${tripId}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "open" });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe("VAL_TRIP_TRANSITION");
  });

  it("cancels a trip with an audit reason and blocks edits after opening", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();
    const created = await createTrip(routeId, busId, departureIn(24));
    const tripId = created.body.data.trip.id as string;

    await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${tripId}/status`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ status: "open" });

    const edit = await request(app)
      .patch(`/api/v1/operators/${operatorAId}/trips/${tripId}`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ routeId });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe("CONFLICT_TRIP_IMMUTABLE");

    const cancelled = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${tripId}/cancel`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({ reason: "Mechanical failure" });

    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.trip.status).toBe("cancelled");
    expect(cancelled.body.data.trip.cancellationReason).toBe("Mechanical failure");
    expect(cancelled.body.data.trip.cancelledBy).toEqual(expect.any(String));

    const cancelAgain = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${tripId}/cancel`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", key())
      .send({});
    expect(cancelAgain.status).toBe(409);
    expect(cancelAgain.body.error.code).toBe("CONFLICT_TRIP_CANCEL");
  });

  it("isolates trips by tenant", async () => {
    const routeId = await createScheduledRoute();
    const busId = await createBus();
    const created = await createTrip(routeId, busId, departureIn(24));
    const tripId = created.body.data.trip.id as string;

    const crossTenant = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips/${tripId}`)
      .set("Authorization", `Bearer ${ownerBToken}`);
    expect(crossTenant.status).toBe(404);
  });
});
