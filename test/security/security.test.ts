import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import type { Express } from "express";
import jwt from "jsonwebtoken";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@btp/obs";
import { hashPassword } from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryReplSet;
let db: DbModule;
let app: Express;
let privateKeyPem: string;

let operatorAId: string;
let operatorBId: string;
let ownerToken: string;
let superToken: string;
let superTokenB: string;
let passengerAToken: string;
let passengerBToken: string;
let passengerBNotificationId: string;

const PASSWORD = "StrongPassword123";

function oid(): string {
  return new db.mongoose.Types.ObjectId().toString();
}

async function login(identifier: string): Promise<string> {
  const response = await request(app)
    .post("/api/v1/auth/staff/login")
    .send({ identifier, password: PASSWORD });
  expect(response.status).toBe(200);
  return response.body.data.accessToken as string;
}

async function createStaffUser(
  tenantId: string | null,
  roleKeys: string[],
  kind: "staff" | "platform",
  email: string,
): Promise<void> {
  await db.User.create({
    tenantId,
    kind,
    email,
    mobile: null,
    passwordHash: await hashPassword(PASSWORD),
    roleKeys,
    status: "active",
    primaryOwner: roleKeys.includes("owner"),
    branchId: null,
  });
}

async function createPassengerWithToken(mobile: string): Promise<{ id: string; token: string }> {
  const passenger = await db.Passenger.create({
    mobile,
    mobileVerifiedAt: new Date(),
    email: null,
    name: "Test Passenger",
    gender: null,
    preferredLang: "bn",
    savedProfiles: [],
    status: "active",
  });
  const passengerId = passenger._id.toString();
  const session = await db.Session.create({
    subjectType: "passenger",
    subjectId: passenger._id,
    tenantId: null,
    refreshTokenHash: randomUUID().replace(/-/g, ""),
    usedRefreshTokenHashes: [],
    familyId: randomUUID(),
    device: { ua: "test", ip: "127.0.0.1", label: null },
    status: "active",
    expiresAt: new Date(Date.now() + 30 * 24 * 3_600_000),
    revokedAt: null,
    revokeReason: null,
    docVersion: 0,
  });
  const token = jwt.sign(
    {
      typ: "passenger",
      roleKeys: ["passenger"],
      tenantId: null,
      branchId: null,
      sid: session._id.toString(),
    },
    privateKeyPem,
    {
      algorithm: "RS256",
      issuer: "btp-api",
      audience: "pax",
      subject: passengerId,
      jwtid: randomUUID(),
      expiresIn: "15m",
    },
  );
  return { id: passengerId, token };
}

function mintStaffToken(
  subject: string,
  overrides: { expiresIn?: number; key?: string; sid?: string } = {},
): string {
  return jwt.sign(
    {
      typ: "staff",
      roleKeys: ["owner"],
      tenantId: operatorAId,
      branchId: null,
      sid: overrides.sid ?? oid(),
    },
    overrides.key ?? privateKeyPem,
    {
      algorithm: "RS256",
      issuer: "btp-api",
      audience: "staff",
      subject,
      jwtid: randomUUID(),
      expiresIn: overrides.expiresIn ?? 900,
    },
  );
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const keyPair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  privateKeyPem = keyPair.privateKey;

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
  process.env.AUTH_JWT_PRIVATE_KEY = keyPair.privateKey;
  process.env.AUTH_JWT_PUBLIC_KEY = keyPair.publicKey;
  process.env.SEARCH_RATE_MAX = "5";
  process.env.CORS_ORIGINS = "http://localhost:3000";

  db = await import("@btp/db");
  await db.connectDatabase(process.env.MONGODB_URI!);
  const { createApp } = await import("../../src/app.js");
  app = createApp();

  const opA = await db.Operator.create({
    slug: "sec-operator-a",
    name: { bn: "এ", en: "Sec A" },
    status: "active",
    payoutAccounts: [
      {
        accountId: "acc-1",
        type: "bank",
        masked: "****1234",
        enc: "ciphertext-that-must-never-leak",
        verified: true,
        holderName: "Owner A",
        status: "approved",
      },
    ],
  });
  const opB = await db.Operator.create({
    slug: "sec-operator-b",
    name: { bn: "বি", en: "Sec B" },
    status: "active",
  });
  operatorAId = opA._id.toString();
  operatorBId = opB._id.toString();

  await createStaffUser(operatorAId, ["owner"], "staff", "owner-a-sec@example.com");
  await createStaffUser(null, ["super_admin"], "platform", "super-a-sec@example.com");
  await createStaffUser(null, ["super_admin"], "platform", "super-b-sec@example.com");

  ownerToken = await login("owner-a-sec@example.com");
  superToken = await login("super-a-sec@example.com");
  superTokenB = await login("super-b-sec@example.com");

  const paxA = await createPassengerWithToken("+8801711000101");
  const paxB = await createPassengerWithToken("+8801711000102");
  passengerAToken = paxA.token;
  passengerBToken = paxB.token;

  const notification = await db.Notification.create({
    tenantId: null,
    recipientType: "passenger",
    recipientId: paxB.id,
    type: "booking_created",
    title: "Booking created",
    body: "Pay before expiry",
    data: {},
    dedupeKey: `sec-test-${randomUUID()}`,
  });
  passengerBNotificationId = notification._id.toString();
}, 180_000);

afterAll(async () => {
  await db.disconnectDatabase();
  await mongo.stop();
});

describe("authentication and authorization", () => {
  it("rejects unauthenticated access to protected endpoints", async () => {
    const bookings = await request(app).get("/api/v1/bookings");
    expect(bookings.status).toBe(401);

    const trips = await request(app).get(`/api/v1/operators/${operatorAId}/trips`);
    expect(trips.status).toBe(401);

    const me = await request(app).get("/api/v1/auth/me");
    expect(me.status).toBe(401);
  });

  it("rejects malformed, tampered, wrong-key, expired and unknown-session tokens", async () => {
    const garbage = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", "Bearer not-a-jwt");
    expect(garbage.status).toBe(401);

    const tampered = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${ownerToken.slice(0, -3)}xyz`);
    expect(tampered.status).toBe(401);

    const otherKey = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const wrongKey = mintStaffToken(oid(), { key: otherKey.privateKey });
    const wrongKeyRes = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${wrongKey}`);
    expect(wrongKeyRes.status).toBe(401);

    const expired = mintStaffToken(oid(), { expiresIn: -10 });
    const expiredRes = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${expired}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe("AUTH_TOKEN_EXPIRED");

    const unknownSession = mintStaffToken(oid());
    const unknownRes = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${unknownSession}`);
    expect(unknownRes.status).toBe(401);
  });

  it("rejects a token whose session was revoked", async () => {
    const token = await login("owner-a-sec@example.com");
    const before = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(before.status).toBe(200);

    const claims = jwt.decode(token) as { sid?: string } | null;
    expect(claims?.sid).toBeTruthy();
    const session = await db.Session.findById(claims!.sid!).lean();
    expect(session?.status).toBe("active");
    await db.Session.findByIdAndUpdate(claims!.sid, {
      status: "revoked",
      revokedAt: new Date(),
      revokeReason: "security_test",
    });

    const after = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${token}`);
    expect(after.status).toBe(401);
  });

  it("does not enumerate accounts on login failure", async () => {
    const unknown = await request(app)
      .post("/api/v1/auth/staff/login")
      .send({ identifier: "nobody-sec@example.com", password: "WrongPassword123" });
    const wrongPassword = await request(app)
      .post("/api/v1/auth/staff/login")
      .send({ identifier: "owner-a-sec@example.com", password: "WrongPassword123" });
    expect(unknown.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error.code).toBe(unknown.body.error.code);
    expect(wrongPassword.body.error.message).toBe(unknown.body.error.message);
    expect(wrongPassword.body.error.details).toEqual(unknown.body.error.details);
  });

  it("blocks privilege escalation and cross-operator access", async () => {
    const escalate = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({ slug: "escalated-op", name: { bn: "x", en: "X" } });
    expect(escalate.status).toBe(403);

    const crossTenant = await request(app)
      .get(`/api/v1/operators/${operatorBId}/trips`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.error.code).toBe("NF_OPERATOR");

    const passengerOnStaffRoute = await request(app)
      .get(`/api/v1/operators/${operatorAId}/trips`)
      .set("Authorization", `Bearer ${passengerAToken}`);
    expect(passengerOnStaffRoute.status).toBe(403);
  });

  it("masks other passengers' notifications as not found", async () => {
    const foreign = await request(app)
      .patch(`/api/v1/notifications/${passengerBNotificationId}/read`)
      .set("Authorization", `Bearer ${passengerAToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({});
    expect(foreign.status).toBe(404);

    const own = await request(app)
      .patch(`/api/v1/notifications/${passengerBNotificationId}/read`)
      .set("Authorization", `Bearer ${passengerBToken}`)
      .set("Idempotency-Key", randomUUID())
      .send({});
    expect(own.status).toBe(200);
  });
});

describe("API protections", () => {
  it("rejects NoSQL injection shaped inputs with 400", async () => {
    const loginInject = await request(app)
      .post("/api/v1/auth/staff/login")
      .send({ identifier: { $ne: null }, password: "x" });
    expect(loginInject.status).toBe(400);

    const searchInject = await request(app).get(
      `/api/v1/search/trips?originLocationId[${encodeURIComponent("$ne")}]=x&destinationLocationId=${oid()}&date=2026-12-20`,
    );
    expect(searchInject.status).toBe(400);

    const tripInject = await request(app).get(
      `/api/v1/trips/${encodeURIComponent(JSON.stringify({ $ne: null }))}`,
    );
    expect(tripInject.status).toBe(400);
  });

  it("rejects oversized payloads with 413", async () => {
    const response = await request(app)
      .post("/api/v1/auth/staff/login")
      .send({ identifier: "x".repeat(300_000), password: "y" });
    expect(response.status).toBe(413);
  });

  it("rate-limits public search per IP", async () => {
    let saw429 = false;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const response = await request(app).get(
        `/api/v1/search/trips?originLocationId=${oid()}&destinationLocationId=${oid()}&date=2026-12-20`,
      );
      if (response.status === 429) {
        saw429 = true;
        expect(response.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
        expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
        break;
      }
      expect([200, 400]).toContain(response.status);
    }
    expect(saw429).toBe(true);
  });

  it("sets security headers and restricts CORS to configured origins", async () => {
    const health = await request(app).get("/api/v1/health");
    // 503 degraded is correct here: no Redis is running in the test env
    expect([200, 503]).toContain(health.status);
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    expect(health.headers["x-powered-by"]).toBeUndefined();
    expect(JSON.stringify(health.body)).not.toContain("mongodb://");

    const evil = await request(app).get("/api/v1/health").set("Origin", "https://evil.example");
    expect(evil.headers["access-control-allow-origin"]).not.toBe("https://evil.example");

    const allowed = await request(app).get("/api/v1/health").set("Origin", "http://localhost:3000");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
  });

  it("does not leak stacks or encrypted payout material in responses", async () => {
    const operator = await request(app)
      .get(`/api/v1/operators/${operatorAId}`)
      .set("Authorization", `Bearer ${superToken}`);
    expect(operator.status).toBe(200);
    expect(JSON.stringify(operator.body)).not.toContain("ciphertext-that-must-never-leak");
    expect(JSON.stringify(operator.body)).not.toContain("node_modules");

    const notFound = await request(app).get("/api/v1/trips/not-an-object-id");
    expect(notFound.status).toBe(400);
    expect(notFound.body.error.stack).toBeUndefined();
    expect(JSON.stringify(notFound.body)).not.toContain("node_modules");
  });
});

describe("log redaction", () => {
  it("redacts secrets at top level and multiple nesting depths", async () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const log = createLogger("info", stream as never);
    log.info(
      {
        password: "pw-top-secret",
        token: "tok-top-secret",
        nested: {
          accessToken: "tok-nested-secret",
          deep: { mobile: "+8801711000999", otpCode: "999999" },
        },
        vars: { code: "654321" },
        req: {
          headers: {
            authorization: "Bearer abc-secret",
            "x-mock-signature": "sig-secret",
            "idempotency-key": "idem-secret",
          },
        },
      },
      "redaction probe",
    );
    log.flush();
    await new Promise((resolve) => setImmediate(resolve));

    const line = chunks.join("").trim().split("\n").at(-1)!;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed["password"]).toBe("[REDACTED]");
    expect(parsed["token"]).toBe("[REDACTED]");
    const nested = parsed["nested"] as Record<string, unknown>;
    expect(nested["accessToken"]).toBe("[REDACTED]");
    const deep = nested["deep"] as Record<string, unknown>;
    expect(deep["mobile"]).toBe("[REDACTED]");
    expect(deep["otpCode"]).toBe("[REDACTED]");
    expect((parsed["vars"] as Record<string, unknown>)["code"]).toBe("[REDACTED]");
    const headers = (parsed["req"] as Record<string, Record<string, unknown>>)["headers"];
    expect(headers["authorization"]).toBe("[REDACTED]");
    expect(headers["x-mock-signature"]).toBe("[REDACTED]");
    expect(headers["idempotency-key"]).toBe("[REDACTED]");
    expect(line).not.toContain("tok-top-secret");
    expect(line).not.toContain("sig-secret");
  });
});

describe("idempotency and webhooks", () => {
  it("scopes idempotency replays per actor and rejects key reuse with a different body", async () => {
    const key = randomUUID();
    const body = { slug: "idem-op-sec", name: { bn: "আইডেম", en: "Idem" } };

    const first = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key)
      .send(body);
    expect(first.status).toBe(201);
    const createdId = first.body.data.operator.id as string;

    const replay = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key)
      .send(body);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.data.operator.id).toBe(createdId);

    const mismatch = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superToken}`)
      .set("Idempotency-Key", key)
      .send({ slug: "idem-op-other", name: { bn: "অন্য", en: "Other" } });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe("IDEMPOTENCY_MISMATCH");

    const otherActor = await request(app)
      .post("/api/v1/operators")
      .set("Authorization", `Bearer ${superTokenB}`)
      .set("Idempotency-Key", key)
      .send({ slug: "idem-op-other-actor", name: { bn: "অন্য অ্যাক্টর", en: "Other Actor" } });
    expect(otherActor.headers["idempotent-replayed"]).toBeUndefined();
    expect(otherActor.status).toBe(201);
    expect(otherActor.body.data.operator.id).not.toBe(createdId);
  });

  it("rejects forged webhook signatures and dedupes replays", async () => {
    const rawBody = JSON.stringify({
      eventId: "evt-sec-replay-1",
      merchantTxnId: "PAY-UNKNOWN-SEC",
      status: "success",
      amountPoisha: 10000,
      currency: "BDT",
      gatewayTxnId: "gw-sec-1",
    });
    const signature = createHmac("sha256", "mock-webhook-secret-dev-only")
      .update(rawBody)
      .digest("hex");

    const forged = await request(app)
      .post("/api/v1/webhooks/mock")
      .set("Content-Type", "application/json")
      .set("x-mock-signature", "deadbeef")
      .send(rawBody);
    expect(forged.status).toBe(401);
    expect(forged.body.error.code).toBe("AUTH_WEBHOOK_SIGNATURE_INVALID");

    const first = await request(app)
      .post("/api/v1/webhooks/mock")
      .set("Content-Type", "application/json")
      .set("x-mock-signature", signature)
      .send(rawBody);
    expect(first.status).toBe(200);
    expect(first.body.data.duplicate).toBe(false);

    const replay = await request(app)
      .post("/api/v1/webhooks/mock")
      .set("Content-Type", "application/json")
      .set("x-mock-signature", signature)
      .send(rawBody);
    expect(replay.status).toBe(200);
    expect(replay.body.data.duplicate).toBe(true);
  });
});
