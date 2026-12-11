import type { Express } from "express";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "@btp/modules";

type DbModule = typeof import("@btp/db");

let mongo: MongoMemoryServer;
let db: DbModule;
let app: Express;
let operatorAId: string;
let operatorBId: string;

const PASSWORD = "StrongPassword123";
const OTHER_PASSWORD = "AnotherPassword456";

function refreshCookieFrom(response: request.Response): string {
  const raw = response.headers["set-cookie"] as string | string[] | undefined;
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = cookies.find((value) => value.startsWith("btp_refresh="));
  if (!cookie) throw new Error("refresh cookie missing");
  return cookie.split(";")[0]!;
}

async function latestOtp(): Promise<string> {
  const event = await db.OutboxEvent.findOne({ type: "PassengerOtpRequested" })
    .sort({ createdAt: -1 })
    .lean()
    .exec();
  if (!event) throw new Error("OTP event missing");
  return (event.payload as { code: string }).code;
}

async function resetToken(): Promise<string> {
  const event = await db.OutboxEvent.findOne({ type: "StaffPasswordResetRequested" })
    .sort({ createdAt: -1 })
    .lean()
    .exec();
  if (!event) throw new Error("reset event missing");
  return (event.payload as { token: string }).token;
}

async function createOperator(slug: string): Promise<string> {
  const operator = await db.Operator.create({
    slug,
    name: { bn: slug, en: slug },
    status: "active",
  });
  return operator._id.toString();
}

async function createStaff(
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

async function login(identifier: string, password = PASSWORD): Promise<request.Response> {
  return request(app).post("/api/v1/auth/staff/login").send({ identifier, password });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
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
  await db.connectDatabase(process.env.MONGODB_URI);
  const { createApp } = await import("../../src/app.js");
  app = createApp();
});

afterAll(async () => {
  await db.disconnectDatabase();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    db.User.deleteMany({}),
    db.Session.deleteMany({}),
    db.OtpRequest.deleteMany({}),
    db.Passenger.deleteMany({}),
    db.PasswordResetToken.deleteMany({}),
    db.OutboxEvent.deleteMany({}),
    db.Operator.deleteMany({}),
  ]);
  operatorAId = await createOperator("operator-a");
  operatorBId = await createOperator("operator-b");
});

describe("staff authentication and tenant authorization", () => {
  it("logs in a staff user, rejects cross-tenant access, and blocks passengers", async () => {
    const owner = await createStaff(operatorAId, ["owner"]);
    const response = await login(owner.email);

    expect(response.status).toBe(200);
    expect(response.body.data.accessToken).toEqual(expect.any(String));
    expect(response.body.data.refreshToken).toBeUndefined();
    expect(response.body.data.user.roleKeys).toEqual(["owner"]);
    expect(refreshCookieFrom(response)).toContain("btp_refresh=");

    const token = response.body.data.accessToken as string;
    const mine = await request(app)
      .get(`/api/v1/operators/${operatorAId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.operator.slug).toBe("operator-a");

    const other = await request(app)
      .get(`/api/v1/operators/${operatorBId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe("NF_OPERATOR");

    const anonymous = await request(app).get(`/api/v1/operators/${operatorAId}`);
    expect(anonymous.status).toBe(401);

    const otpRequest = await request(app)
      .post("/api/v1/auth/passenger/otp/request")
      .send({ mobile: "01712345678" });
    expect(otpRequest.status).toBe(200);
    const otpVerify = await request(app)
      .post("/api/v1/auth/passenger/otp/verify")
      .send({ mobile: "01712345678", code: await latestOtp() });
    expect(otpVerify.status).toBe(200);

    const passengerToken = otpVerify.body.data.accessToken as string;
    const forbidden = await request(app)
      .get(`/api/v1/operators/${operatorAId}`)
      .set("Authorization", `Bearer ${passengerToken}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("AUTHZ_FORBIDDEN");
  });

  it("rejects invalid credentials and locks an account after repeated failures", async () => {
    const user = await createStaff(operatorAId, ["counter_staff"]);
    const wrong = await login(user.email, "WrongPassword123");
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("AUTH_INVALID_CREDENTIALS");

    for (let i = 0; i < Number(process.env.AUTH_LOGIN_MAX_FAILURES ?? 5); i += 1) {
      await login(user.email, "WrongPassword123");
    }
    const locked = await login(user.email);
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe("AUTH_ACCOUNT_LOCKED");
  });

  it("rotates refresh tokens, detects reuse, and revokes the family", async () => {
    const user = await createStaff(operatorAId, ["owner"]);
    const first = await login(user.email);
    const firstCookie = refreshCookieFrom(first);

    const rotated = await request(app).post("/api/v1/auth/refresh").set("Cookie", firstCookie);
    expect(rotated.status).toBe(200);
    const rotatedAccess = rotated.body.data.accessToken as string;

    const reuse = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", firstCookie)
      .send({});
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe("AUTH_REFRESH_REUSED");

    const afterReuse = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${rotatedAccess}`);
    expect(afterReuse.status).toBe(401);
    expect(afterReuse.body.error.code).toBe("AUTH_SESSION_REVOKED");
  });

  it("supports logout-all and password change revocation", async () => {
    const user = await createStaff(operatorAId, ["owner"]);
    const first = await login(user.email);
    const second = await login(user.email);
    const secondToken = second.body.data.accessToken as string;

    const changed = await request(app)
      .post("/api/v1/auth/password/change")
      .set("Authorization", `Bearer ${secondToken}`)
      .send({ currentPassword: PASSWORD, newPassword: OTHER_PASSWORD });
    expect(changed.status).toBe(204);

    const oldLogin = await login(user.email);
    expect(oldLogin.status).toBe(401);
    const newLogin = await login(user.email, OTHER_PASSWORD);
    expect(newLogin.status).toBe(200);

    const logoutAll = await request(app)
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${newLogin.body.data.accessToken as string}`)
      .send({});
    expect(logoutAll.status).toBe(200);

    const me = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${first.body.data.accessToken as string}`);
    expect(me.status).toBe(401);
  });

  it("lists sessions, revokes another session, and logs out the current one", async () => {
    const user = await createStaff(operatorAId, ["owner"]);
    const first = await login(user.email);
    const second = await login(user.email);
    const firstToken = first.body.data.accessToken as string;
    const secondToken = second.body.data.accessToken as string;

    const listed = await request(app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${secondToken}`);
    expect(listed.status).toBe(200);
    const sessions = listed.body.data.sessions as { id: string; current: boolean }[];
    expect(sessions).toHaveLength(2);
    const current = sessions.find((session) => session.current);
    expect(current).toBeDefined();

    const revokeOther = sessions.find((session) => !session.current);
    if (!revokeOther) throw new Error("other session missing");
    const revoked = await request(app)
      .delete(`/api/v1/auth/sessions/${revokeOther.id}`)
      .set("Authorization", `Bearer ${secondToken}`);
    expect(revoked.status).toBe(204);
    expect(
      (await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${firstToken}`))
        .status,
    ).toBe(401);

    const loggedOut = await request(app)
      .post("/api/v1/auth/logout")
      .set("Cookie", refreshCookieFrom(second))
      .send({});
    expect(loggedOut.status).toBe(204);
    expect(
      (await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${secondToken}`))
        .status,
    ).toBe(401);
  });

  it("resets a staff password without account enumeration", async () => {
    const user = await createStaff(operatorAId, ["accountant"]);

    const unknown = await request(app)
      .post("/api/v1/auth/password/forgot")
      .send({ email: "missing@example.com" });
    expect(unknown.status).toBe(202);
    expect(unknown.body.data.message).not.toContain("missing");

    const known = await request(app)
      .post("/api/v1/auth/password/forgot")
      .send({ email: user.email });
    expect(known.status).toBe(202);
    expect(JSON.stringify(known.body)).not.toContain("token");

    const token = await resetToken();
    const reset = await request(app)
      .post("/api/v1/auth/password/reset")
      .send({ token, newPassword: OTHER_PASSWORD });
    expect(reset.status).toBe(204);

    const replay = await request(app)
      .post("/api/v1/auth/password/reset")
      .send({ token, newPassword: PASSWORD });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("AUTH_RESET_TOKEN_INVALID");

    expect((await login(user.email)).status).toBe(401);
    expect((await login(user.email, OTHER_PASSWORD)).status).toBe(200);
  });
});
