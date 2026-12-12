import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { configureSearchRuntime, hashPassword, searchTrips } from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryReplSet;
let db: DbModule;
let app: Express;

let operatorAId: string;
let operatorBId: string;
let busAId: string;
let busBId: string;
let routeAId: string;
let routeBId: string;
let originId: string;
let middleId: string;
let destinationId: string;
let tripAId: string;
let tripBId: string;
let tripCId: string;
let tripDraftId: string;
let ownerAToken: string;

const PASSWORD = "StrongPassword123";
const HOUR_MS = 3_600_000;

class FakeCache {
  store = new Map<string, { value: string; expiresAt: number }>();
  gets = 0;
  sets = 0;
  deletesByPrefix = 0;

  async get(key: string): Promise<string | null> {
    this.gets += 1;
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds = 30): Promise<void> {
    this.sets += 1;
    this.store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  expireAll(): void {
    for (const entry of this.store.values()) {
      entry.expiresAt = Date.now() - 1;
    }
  }

  async deleteByPrefix(prefix: string): Promise<void> {
    this.deletesByPrefix += 1;
    for (const key of [...this.store.keys()]) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  reset(): void {
    this.store.clear();
    this.gets = 0;
    this.sets = 0;
    this.deletesByPrefix = 0;
  }
}

const fakeCache = new FakeCache();

function oid(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

function dhakaShifted(daysFromToday: number): Date {
  const shifted = new Date(Date.now() + 6 * HOUR_MS);
  shifted.setUTCDate(shifted.getUTCDate() + daysFromToday);
  return shifted;
}

function dhakaDateStr(daysFromToday: number): string {
  const shifted = dhakaShifted(daysFromToday);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function dhakaAt(daysFromToday: number, hour: number, minute = 0): Date {
  const shifted = dhakaShifted(daysFromToday);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute) -
      6 * HOUR_MS,
  );
}

function tomorrow(): string {
  return dhakaDateStr(1);
}

async function createLayout(tenantId: string, seatKeys: string[]): Promise<string> {
  const layout = await db.SeatLayout.create({
    tenantId,
    name: `L-${randomUUID()}`,
    currentVersion: 1,
  });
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

function stopsFor(departure: Date) {
  return [
    { seq: 0, locationId: originId, atUtc: departure, canBoard: true, canDrop: false },
    {
      seq: 1,
      locationId: middleId,
      atUtc: new Date(departure.getTime() + 60 * 60_000),
      canBoard: true,
      canDrop: true,
    },
    {
      seq: 2,
      locationId: destinationId,
      atUtc: new Date(departure.getTime() + 180 * 60_000),
      canBoard: false,
      canDrop: true,
    },
  ];
}

async function createTripRow(input: {
  tenantId: string;
  routeId: string;
  busId: string;
  departure: Date;
  status: string;
  seatKeys: string[];
}): Promise<string> {
  const layoutVersionId = input.tenantId === operatorAId ? layoutAVersionId : layoutBVersionId;
  const trip = await db.Trip.create({
    tenantId: input.tenantId,
    routeId: input.routeId,
    busId: input.busId,
    layoutVersionId,
    departureAtUtc: input.departure,
    arrivalAtUtc: new Date(input.departure.getTime() + 180 * 60_000),
    status: input.status,
    salesOpenAt: new Date(Date.now() - HOUR_MS),
    onlineSalesCutoffAt: new Date(input.departure.getTime() - 15 * 60_000),
    seatCount: input.seatKeys.length,
    seatKeysSnapshot: input.seatKeys,
    stops: stopsFor(input.departure),
    crew: [],
  });
  return trip._id.toString();
}

let layoutAVersionId: string;
let layoutBVersionId: string;

async function seedSeats(tripId: string, tenantId: string, kind: "mixed" | "free"): Promise<void> {
  const base = { tenantId, tripId };
  if (kind === "free") {
    await db.TripSeat.create({ ...base, seatKey: "1A", seatType: "window", status: "available" });
    await db.TripSeat.create({ ...base, seatKey: "1B", seatType: "aisle", status: "available" });
    return;
  }
  const fakeBookingId = oid();
  await db.TripSeat.create({ ...base, seatKey: "1A", seatType: "window", status: "available" });
  await db.TripSeat.create({ ...base, seatKey: "1B", seatType: "aisle", status: "available" });
  await db.TripSeat.create({
    ...base,
    seatKey: "2A",
    seatType: "window",
    status: "sold",
    bookingId: fakeBookingId,
    occupiedSegments: [{ fromSeq: 0, toSeq: 2, bookingId: fakeBookingId, seatBookingId: oid() }],
  });
  await db.TripSeat.create({
    ...base,
    seatKey: "2B",
    seatType: "aisle",
    status: "held",
    holdId: oid(),
    holdExpiresAt: new Date(Date.now() - 60_000),
  });
  await db.TripSeat.create({
    ...base,
    seatKey: "3A",
    seatType: "window",
    status: "blocked",
    blockReason: "vip",
  });
}

async function login(identifier: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/staff/login")
    .send({ identifier, password: PASSWORD });
  expect(response.status).toBe(200);
  return response.body.data.accessToken as string;
}

function searchUrl(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    originLocationId: originId,
    destinationLocationId: destinationId,
    date: tomorrow(),
    ...overrides,
  });
  return `/api/v1/search/trips?${params.toString()}`;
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
  await Promise.all([
    db.Trip.createIndexes(),
    db.Route.createIndexes(),
    db.TripSeat.createIndexes(),
    db.SegmentFare.createIndexes(),
    db.Bus.createIndexes(),
    db.Operator.createIndexes(),
  ]);
  const { createApp } = await import("../../src/app.js");
  app = createApp();
  configureSearchRuntime({ cache: fakeCache, ttlSeconds: 30 });
}, 180_000);

afterAll(async () => {
  await db.disconnectDatabase();
  await mongo.stop();
});

beforeEach(async () => {
  fakeCache.reset();
  await Promise.all([
    db.User.deleteMany({}),
    db.Session.deleteMany({}),
    db.Operator.deleteMany({}),
    db.Bus.deleteMany({}),
    db.Route.deleteMany({}),
    db.Trip.deleteMany({}),
    db.TripSeat.deleteMany({}),
    db.SegmentFare.deleteMany({}),
    db.SeatLayout.deleteMany({}),
    db.SeatLayoutVersion.deleteMany({}),
    db.OutboxEvent.deleteMany({}),
    db.IdempotencyRecord.deleteMany({}),
  ]);

  const opA = await db.Operator.create({
    slug: "operator-a",
    name: { bn: "অপারেটর এ", en: "Operator A" },
    status: "active",
  });
  const opB = await db.Operator.create({
    slug: "operator-b",
    name: { bn: "অপারেটর বি", en: "Operator B" },
    status: "active",
  });
  operatorAId = opA._id.toString();
  operatorBId = opB._id.toString();

  layoutAVersionId = await createLayout(operatorAId, ["1A", "1B", "2A", "2B", "3A"]);
  layoutBVersionId = await createLayout(operatorBId, ["1A", "1B"]);

  const busA = await db.Bus.create({
    tenantId: operatorAId,
    registrationNo: "A-1",
    make: "Hino",
    model: "AK1",
    busType: "ac",
    amenities: ["wifi"],
    layoutVersionId: layoutAVersionId,
    status: "active",
  });
  const busB = await db.Bus.create({
    tenantId: operatorBId,
    registrationNo: "B-1",
    make: "Tata",
    model: "LP",
    busType: "non_ac",
    amenities: [],
    layoutVersionId: layoutBVersionId,
    status: "active",
  });
  busAId = busA._id.toString();
  busBId = busB._id.toString();

  originId = oid();
  middleId = oid();
  destinationId = oid();
  const routeStops = (tenantId: string) => ({
    tenantId,
    name: "Dhaka - Chattogram",
    originLocationId: originId,
    destinationLocationId: destinationId,
    stops: [
      {
        seq: 0,
        locationId: originId,
        offsetMin: 0,
        canBoard: true,
        canDrop: false,
        landmark: "Arambagh",
      },
      {
        seq: 1,
        locationId: middleId,
        offsetMin: 60,
        canBoard: true,
        canDrop: true,
        landmark: null,
      },
      {
        seq: 2,
        locationId: destinationId,
        offsetMin: 180,
        canBoard: false,
        canDrop: true,
        landmark: null,
      },
    ],
    status: "active",
  });
  routeAId = (await db.Route.create(routeStops(operatorAId)))._id.toString();
  routeBId = (await db.Route.create(routeStops(operatorBId)))._id.toString();

  const past = new Date(Date.now() - 24 * HOUR_MS);
  const fare = (
    tenantId: string,
    routeId: string,
    from: number,
    to: number,
    busType: string,
    amount: number,
  ) =>
    db.SegmentFare.create({
      tenantId,
      routeId,
      fromStopSeq: from,
      toStopSeq: to,
      busType,
      baseFarePoisha: amount,
      effectiveFrom: past,
      effectiveTo: null,
    });
  await Promise.all([
    fare(operatorAId, routeAId, 0, 2, "ac", 80000),
    fare(operatorAId, routeAId, 0, 1, "ac", 30000),
    fare(operatorAId, routeAId, 1, 2, "ac", 50000),
    fare(operatorBId, routeBId, 0, 2, "non_ac", 60000),
    fare(operatorBId, routeBId, 0, 1, "non_ac", 25000),
    fare(operatorBId, routeBId, 1, 2, "non_ac", 40000),
  ]);

  tripAId = await createTripRow({
    tenantId: operatorAId,
    routeId: routeAId,
    busId: busAId,
    departure: dhakaAt(1, 8),
    status: "open",
    seatKeys: ["1A", "1B", "2A", "2B", "3A"],
  });
  await seedSeats(tripAId, operatorAId, "mixed");

  tripBId = await createTripRow({
    tenantId: operatorBId,
    routeId: routeBId,
    busId: busBId,
    departure: dhakaAt(1, 14),
    status: "open",
    seatKeys: ["1A", "1B"],
  });
  await seedSeats(tripBId, operatorBId, "free");

  tripCId = await createTripRow({
    tenantId: operatorAId,
    routeId: routeAId,
    busId: busAId,
    departure: dhakaAt(2, 8),
    status: "open",
    seatKeys: ["1A", "1B", "2A", "2B", "3A"],
  });
  await seedSeats(tripCId, operatorAId, "free");

  tripDraftId = await createTripRow({
    tenantId: operatorAId,
    routeId: routeAId,
    busId: busAId,
    departure: dhakaAt(1, 9),
    status: "draft",
    seatKeys: ["1A", "1B", "2A", "2B", "3A"],
  });

  const owner = await db.User.create({
    tenantId: operatorAId,
    kind: "staff",
    email: "owner-a@example.com",
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys: ["owner"],
    status: "active",
    primaryOwner: true,
    branchId: null,
  });
  ownerAToken = await login(owner.email);
}, 60_000);

describe("trip search", () => {
  it("returns saleable trips for the pair and Dhaka date with fare, seats and boarding points", async () => {
    const response = await request(app).get(searchUrl());
    expect(response.status).toBe(200);
    const trips = response.body.data.trips as Array<Record<string, unknown>>;
    expect(response.body.data.pagination.total).toBe(2);
    const ids = trips.map((t) => t.tripId);
    expect(ids).toContain(tripAId);
    expect(ids).toContain(tripBId);
    expect(ids).not.toContain(tripCId);
    expect(ids).not.toContain(tripDraftId);

    const a = trips.find((t) => t.tripId === tripAId)!;
    expect(a.minFarePoisha).toBe(80000);
    expect(a.busType).toBe("ac");
    expect((a.operator as { slug: string }).slug).toBe("operator-a");
    expect(a.seats).toEqual({ total: 5, availableApprox: 3, sold: 1, held: 0, blocked: 1 });
    expect(a.durationMin).toBe(180);
    const boarding = a.boardingPoints as Array<{ seq: number; landmark: string | null }>;
    expect(boarding[0]).toMatchObject({ seq: 0, landmark: "Arambagh" });
    expect(boarding).toHaveLength(2);
  });

  it("matches a middle stoppage as boarding point with segment fare", async () => {
    const response = await request(app).get(
      searchUrl({ originLocationId: middleId, destinationLocationId: destinationId }),
    );
    expect(response.status).toBe(200);
    const trips = response.body.data.trips as Array<Record<string, unknown>>;
    expect(response.body.data.pagination.total).toBe(2);
    const a = trips.find((t) => t.tripId === tripAId)!;
    expect(a.minFarePoisha).toBe(50000);
    expect(a.durationMin).toBe(120);
    expect(a.boardingStopSeq).toBe(1);
  });

  it("returns empty for a reverse pair and for a dropped-only origin", async () => {
    const reversed = await request(app).get(
      searchUrl({ originLocationId: destinationId, destinationLocationId: originId }),
    );
    expect(reversed.status).toBe(200);
    expect(reversed.body.data.pagination.total).toBe(0);
    expect(reversed.body.data.trips).toEqual([]);

    const unknown = await request(app).get(
      searchUrl({ originLocationId: oid(), destinationLocationId: oid() }),
    );
    expect(unknown.status).toBe(200);
    expect(unknown.body.data.pagination.total).toBe(0);
  });

  it("filters by travel date", async () => {
    const response = await request(app).get(searchUrl({ date: dhakaDateStr(2) }));
    expect(response.status).toBe(200);
    expect(response.body.data.pagination.total).toBe(1);
    expect(response.body.data.trips[0].tripId).toBe(tripCId);
  });

  it("filters by bus type, fare range, amenity and operator", async () => {
    const ac = await request(app).get(searchUrl({ busType: "ac" }));
    expect(ac.body.data.pagination.total).toBe(1);
    expect(ac.body.data.trips[0].tripId).toBe(tripAId);

    const cheap = await request(app).get(searchUrl({ maxFarePoisha: "70000", sort: "price_asc" }));
    expect(cheap.body.data.pagination.total).toBe(1);
    expect(cheap.body.data.trips[0].tripId).toBe(tripBId);

    const wifi = await request(app).get(searchUrl({ amenity: "wifi" }));
    expect(wifi.body.data.pagination.total).toBe(1);
    expect(wifi.body.data.trips[0].tripId).toBe(tripAId);

    const opB = await request(app).get(searchUrl({ operatorId: operatorBId }));
    expect(opB.body.data.pagination.total).toBe(1);
    expect(opB.body.data.trips[0].tripId).toBe(tripBId);
  });

  it("filters by departure clock window in Asia/Dhaka", async () => {
    const morning = await request(app).get(searchUrl({ departFrom: "07:00", departTo: "10:00" }));
    expect(morning.body.data.pagination.total).toBe(1);
    expect(morning.body.data.trips[0].tripId).toBe(tripAId);

    const lateArrival = await request(app).get(searchUrl({ arriveFrom: "16:00" }));
    expect(lateArrival.body.data.pagination.total).toBe(1);
    expect(lateArrival.body.data.trips[0].tripId).toBe(tripBId);
  });

  it("sorts by price, departure, duration and seats with deterministic ties", async () => {
    const priceAsc = await request(app).get(searchUrl({ sort: "price_asc" }));
    expect(priceAsc.body.data.trips.map((t: { tripId: string }) => t.tripId)).toEqual([
      tripBId,
      tripAId,
    ]);

    const priceDesc = await request(app).get(searchUrl({ sort: "price_desc" }));
    expect(priceDesc.body.data.trips.map((t: { tripId: string }) => t.tripId)).toEqual([
      tripAId,
      tripBId,
    ]);

    const depDesc = await request(app).get(searchUrl({ sort: "departure_desc" }));
    expect(depDesc.body.data.trips[0].tripId).toBe(tripBId);

    const seatsDesc = await request(app).get(searchUrl({ sort: "seats_desc" }));
    // A has 3 approx available (incl. expired hold), B has 2
    expect(seatsDesc.body.data.trips[0].tripId).toBe(tripAId);

    configureSearchRuntime({ cache: null, ttlSeconds: 0 });
    try {
      const again = await request(app).get(searchUrl({ sort: "duration_asc" }));
      const repeat = await request(app).get(searchUrl({ sort: "duration_asc" }));
      expect(again.body.data.trips.map((t: { tripId: string }) => t.tripId)).toEqual(
        repeat.body.data.trips.map((t: { tripId: string }) => t.tripId),
      );
    } finally {
      configureSearchRuntime({ cache: fakeCache, ttlSeconds: 30 });
    }
  });

  it("filters by required available seats using approx availability", async () => {
    const response = await request(app).get(searchUrl({ seats: "3" }));
    expect(response.body.data.pagination.total).toBe(1);
    expect(response.body.data.trips[0].tripId).toBe(tripAId);
  });

  it("paginates without overlap", async () => {
    const page1 = await request(app).get(searchUrl({ limit: "1", page: "1" }));
    const page2 = await request(app).get(searchUrl({ limit: "1", page: "2" }));
    expect(page1.body.data.pagination).toMatchObject({ total: 2, totalPages: 2 });
    expect(page1.body.data.trips[0].tripId).toBe(tripAId);
    expect(page2.body.data.trips[0].tripId).toBe(tripBId);
  });

  it("rejects invalid query parameters with 400", async () => {
    const cases = [
      `/api/v1/search/trips?originLocationId=${originId}&destinationLocationId=${destinationId}`,
      searchUrl({ destinationLocationId: originId }),
      searchUrl({ date: "2026-02-31" }),
      searchUrl({ sort: "bogus" }),
      searchUrl({ minFarePoisha: "90000", maxFarePoisha: "10000" }),
      searchUrl({ seats: "0" }),
      searchUrl({ departFrom: "25:00" }),
      searchUrl({ unknownParam: "x" }),
    ];
    for (const url of cases) {
      const response = await request(app).get(url);
      expect(response.status, url).toBe(400);
    }
  });

  it("is public without authentication", async () => {
    const response = await request(app).get(searchUrl()).set("Authorization", "Bearer garbage");
    expect(response.status).toBe(200);
  });

  it("hides trips that are not saleable: suspended operator, inactive bus, future sales, passed cutoff, inactive route, missing or not-yet-effective fare", async () => {
    const opC = await db.Operator.create({
      slug: "operator-c",
      name: { bn: "অপারেটর সি", en: "Operator C" },
      status: "suspended",
    });
    const opCId = opC._id.toString();
    const layoutCVersionId = await createLayout(opCId, ["1A", "1B"]);
    const busC = await db.Bus.create({
      tenantId: opCId,
      registrationNo: "C-1",
      make: "Hino",
      model: "AK1",
      busType: "ac",
      amenities: [],
      layoutVersionId: layoutCVersionId,
      status: "active",
    });
    const stops = (offset: number) => [
      { seq: 0, locationId: originId, offsetMin: 0, canBoard: true, canDrop: false },
      { seq: 1, locationId: middleId, offsetMin: 60 + offset, canBoard: true, canDrop: true },
      {
        seq: 2,
        locationId: destinationId,
        offsetMin: 180 + offset,
        canBoard: false,
        canDrop: true,
      },
    ];

    const hiddenIds: string[] = [];

    // suspended operator trip (with fare)
    const routeC = await db.Route.create({
      tenantId: opCId,
      name: "C route",
      originLocationId: originId,
      destinationLocationId: destinationId,
      stops: stops(0),
      status: "active",
    });
    await db.SegmentFare.create({
      tenantId: opCId,
      routeId: routeC._id,
      fromStopSeq: 0,
      toStopSeq: 2,
      busType: "ac",
      baseFarePoisha: 50000,
      effectiveFrom: new Date(Date.now() - HOUR_MS),
      effectiveTo: null,
    });
    hiddenIds.push(
      await createTripRow({
        tenantId: opCId,
        routeId: routeC._id.toString(),
        busId: busC._id.toString(),
        departure: dhakaAt(1, 18),
        status: "open",
        seatKeys: ["1A", "1B"],
      }),
    );
    // point createTripRow's layout at C's layout via direct update is unnecessary for search

    // inactive bus trip on route A
    const inactiveBus = await db.Bus.create({
      tenantId: operatorAId,
      registrationNo: "A-9",
      make: "Hino",
      model: "AK1",
      busType: "ac",
      amenities: [],
      layoutVersionId: layoutAVersionId,
      status: "maintenance",
    });
    hiddenIds.push(
      await createTripRow({
        tenantId: operatorAId,
        routeId: routeAId,
        busId: inactiveBus._id.toString(),
        departure: dhakaAt(1, 19),
        status: "open",
        seatKeys: ["1A", "1B", "2A", "2B", "3A"],
      }),
    );

    // future salesOpenAt
    const futureSalesId = await createTripRow({
      tenantId: operatorAId,
      routeId: routeAId,
      busId: busAId,
      departure: dhakaAt(1, 20),
      status: "open",
      seatKeys: ["1A", "1B", "2A", "2B", "3A"],
    });
    await db.Trip.findByIdAndUpdate(futureSalesId, {
      salesOpenAt: new Date(Date.now() + HOUR_MS),
    });
    hiddenIds.push(futureSalesId);

    // passed online cutoff
    const passedCutoffId = await createTripRow({
      tenantId: operatorAId,
      routeId: routeAId,
      busId: busAId,
      departure: dhakaAt(1, 21),
      status: "open",
      seatKeys: ["1A", "1B", "2A", "2B", "3A"],
    });
    await db.Trip.findByIdAndUpdate(passedCutoffId, {
      onlineSalesCutoffAt: new Date(Date.now() - 60_000),
    });
    hiddenIds.push(passedCutoffId);

    // inactive route trip
    const inactiveRoute = await db.Route.create({
      tenantId: operatorAId,
      name: "Inactive route",
      originLocationId: originId,
      destinationLocationId: destinationId,
      stops: stops(0),
      status: "inactive",
    });
    await db.SegmentFare.create({
      tenantId: operatorAId,
      routeId: inactiveRoute._id,
      fromStopSeq: 0,
      toStopSeq: 2,
      busType: "ac",
      baseFarePoisha: 50000,
      effectiveFrom: new Date(Date.now() - HOUR_MS),
      effectiveTo: null,
    });
    hiddenIds.push(
      await createTripRow({
        tenantId: operatorAId,
        routeId: inactiveRoute._id.toString(),
        busId: busAId,
        departure: dhakaAt(1, 22),
        status: "open",
        seatKeys: ["1A", "1B", "2A", "2B", "3A"],
      }),
    );

    // no fare for (operator A, route A, non_ac): cross-tenant bus on A trip
    const noFareId = await createTripRow({
      tenantId: operatorAId,
      routeId: routeAId,
      busId: busBId,
      departure: dhakaAt(1, 23),
      status: "open",
      seatKeys: ["1A", "1B", "2A", "2B", "3A"],
    });
    hiddenIds.push(noFareId);

    // fare effective only in the future (after now, before departure)
    const routeD = await db.Route.create({
      tenantId: operatorBId,
      name: "Future fare route",
      originLocationId: originId,
      destinationLocationId: destinationId,
      stops: stops(0),
      status: "active",
    });
    const futureFareDeparture = dhakaAt(1, 23, 30);
    await db.SegmentFare.create({
      tenantId: operatorBId,
      routeId: routeD._id,
      fromStopSeq: 0,
      toStopSeq: 2,
      busType: "non_ac",
      baseFarePoisha: 70000,
      effectiveFrom: new Date(futureFareDeparture.getTime() - HOUR_MS),
      effectiveTo: null,
    });
    hiddenIds.push(
      await createTripRow({
        tenantId: operatorBId,
        routeId: routeD._id.toString(),
        busId: busBId,
        departure: futureFareDeparture,
        status: "open",
        seatKeys: ["1A", "1B"],
      }),
    );

    fakeCache.reset();
    const response = await request(app).get(searchUrl());
    expect(response.status).toBe(200);
    expect(response.body.data.pagination.total).toBe(2);
    const ids = response.body.data.trips.map((t: { tripId: string }) => t.tripId);
    for (const hiddenId of hiddenIds) {
      expect(ids).not.toContain(hiddenId);
    }

    const detail = await request(app).get(`/api/v1/trips/${noFareId}`);
    expect(detail.status).toBe(404);
  });

  it("recomputes after cached entries expire", async () => {
    const first = await request(app).get(searchUrl());
    expect(first.body.data.pagination.total).toBe(2);
    expect(fakeCache.sets).toBe(1);
    fakeCache.expireAll();
    const second = await request(app).get(searchUrl());
    expect(second.body.data.pagination.total).toBe(2);
    expect(fakeCache.sets).toBe(2);
  });

  it("serves cached results until a trip change invalidates the cache", async () => {
    const first = await request(app).get(searchUrl());
    expect(first.body.data.pagination.total).toBe(2);
    expect(fakeCache.sets).toBe(1);

    const second = await request(app).get(searchUrl());
    expect(second.body.data.pagination.total).toBe(2);
    expect(fakeCache.sets).toBe(1);
    expect(fakeCache.gets).toBeGreaterThanOrEqual(2);

    const cancelled = await request(app)
      .post(`/api/v1/operators/${operatorAId}/trips/${tripAId}/cancel`)
      .set("Authorization", `Bearer ${ownerAToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({});
    expect(cancelled.status).toBe(200);
    expect(fakeCache.deletesByPrefix).toBeGreaterThanOrEqual(1);

    const after = await request(app).get(searchUrl());
    expect(after.body.data.pagination.total).toBe(1);
    expect(after.body.data.trips[0].tripId).toBe(tripBId);
  });
});

describe("discovery endpoints", () => {
  it("lists available routes and filters by origin", async () => {
    const all = await request(app).get("/api/v1/search/routes");
    expect(all.status).toBe(200);
    expect(all.body.data.pagination.total).toBe(2);

    const filtered = await request(app).get(`/api/v1/search/routes?originLocationId=${originId}`);
    expect(filtered.body.data.pagination.total).toBe(2);

    const none = await request(app).get(`/api/v1/search/routes?originLocationId=${oid()}`);
    expect(none.body.data.pagination.total).toBe(0);
  });

  it("ranks popular routes by upcoming trip count", async () => {
    const response = await request(app).get("/api/v1/search/popular-routes?limit=5");
    expect(response.status).toBe(200);
    expect(response.body.data.routes[0].routeId).toBe(routeAId);
    expect(response.body.data.routes[0].upcomingTripCount).toBeGreaterThanOrEqual(2);
  });

  it("lists operators unscoped and scoped to a pair and date", async () => {
    const all = await request(app).get("/api/v1/search/operators");
    expect(all.status).toBe(200);
    expect(all.body.data.pagination.total).toBe(2);

    const scoped = await request(app).get(
      `/api/v1/search/operators?originLocationId=${originId}&destinationLocationId=${destinationId}&date=${tomorrow()}`,
    );
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.pagination.total).toBe(2);
    const slugs = scoped.body.data.operators.map((o: { slug: string }) => o.slug).sort();
    expect(slugs).toEqual(["operator-a", "operator-b"]);
  });

  it("returns public trip detail only for open trips", async () => {
    const open = await request(app).get(`/api/v1/trips/${tripAId}`);
    expect(open.status).toBe(200);
    expect(open.body.data.trip.tripId).toBe(tripAId);

    const draft = await request(app).get(`/api/v1/trips/${tripDraftId}`);
    expect(draft.status).toBe(404);
  });
});

describe("benchmark", () => {
  it("measures uncached search latency over seeded data", async () => {
    // Add 40 more open trips on the two routes tomorrow at varied hours.
    for (let i = 0; i < 40; i += 1) {
      const useA = i % 2 === 0;
      const tripId = await createTripRow({
        tenantId: useA ? operatorAId : operatorBId,
        routeId: useA ? routeAId : routeBId,
        busId: useA ? busAId : busBId,
        departure: dhakaAt(1, 6 + (Math.floor(i / 4) % 16), (i % 4) * 15 + 7),
        status: "open",
        seatKeys: useA ? ["1A", "1B", "2A", "2B", "3A"] : ["1A", "1B"],
      });
      await seedSeats(tripId, useA ? operatorAId : operatorBId, "free");
    }

    configureSearchRuntime({ cache: null, ttlSeconds: 0 });
    try {
      const query = {
        originLocationId: originId,
        destinationLocationId: destinationId,
        date: tomorrow(),
        page: 1,
        limit: 20,
        sort: "departure_asc" as const,
      };
      const samples: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const started = performance.now();
        const page = await searchTrips(query);
        samples.push(performance.now() - started);
        expect(page.total).toBeGreaterThanOrEqual(42);
      }
      samples.sort((a, b) => a - b);
      const median = samples[Math.floor(samples.length / 2)]!;
      const p95 = samples[Math.floor(samples.length * 0.95)]!;
      console.info(
        `[search-benchmark] trips=42 runs=20 medianMs=${median.toFixed(1)} p95Ms=${p95.toFixed(1)} maxMs=${samples[samples.length - 1]!.toFixed(1)}`,
      );
      expect(median).toBeLessThan(800);
    } finally {
      configureSearchRuntime({ cache: fakeCache, ttlSeconds: 30 });
    }
  }, 120_000);
});
