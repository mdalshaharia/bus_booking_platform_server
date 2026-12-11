import type { Request } from "express";
import {
  beginMfaSetup,
  changePassword,
  disableMfa,
  enableMfa,
  forgotStaffPassword,
  listSessions,
  logout,
  logoutAll,
  refreshSession,
  requestPassengerOtp,
  resetPassword,
  revokeOwnSession,
  staffLogin,
  verifyPassengerOtp,
  type IssuedAuth,
  type RequestContext,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { authHttpConfig } from "../../config/auth.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { clearRefreshCookie, readRefreshToken, setRefreshCookie } from "./cookies.js";
import { AppError } from "../../lib/errors.js";
import type { AuthActor } from "@btp/modules";

function requireActor(req: Request): AuthActor {
  if (!req.auth) {
    throw new AppError({
      code: "AUTH_TOKEN_MISSING",
      message: "Access token is required",
      httpStatus: 401,
      logLevel: "debug",
    });
  }
  return req.auth;
}

function requestContext(req: Request, deviceId?: string): RequestContext {
  return {
    ip: req.ip ?? req.socket.remoteAddress ?? "",
    userAgent: req.header("user-agent") ?? "",
    deviceId: deviceId ?? req.header("x-device-id") ?? null,
  };
}

function authResponse(issued: IssuedAuth): Record<string, unknown> {
  const data: Record<string, unknown> = {
    accessToken: issued.accessToken,
    tokenType: "Bearer",
    expiresIn: issued.expiresIn,
    user: issued.profile,
  };
  if (authHttpConfig.refreshInBody) {
    data.refreshToken = issued.refreshToken;
  }
  return data;
}

export const requestOtp = asyncHandler(async (req, res) => {
  const body = req.body as { mobile: string };
  const result = await requestPassengerOtp(body.mobile, requestContext(req));
  sendSuccess(
    res,
    {
      expiresAt: result.expiresAt,
      resendAfterSeconds: result.resendAfterSeconds,
    },
    { meta: { message: "If the number is valid, an OTP will be sent" } },
  );
});

export const verifyOtp = asyncHandler(async (req, res) => {
  const body = req.body as {
    mobile: string;
    code: string;
    deviceId?: string;
    name?: string;
    email?: string;
    gender?: "male" | "female" | "other";
    preferredLang?: "bn" | "en";
  };
  const issued = await verifyPassengerOtp(
    body.mobile,
    body.code,
    requestContext(req, body.deviceId),
    {
      name: body.name,
      email: body.email,
      gender: body.gender,
      preferredLang: body.preferredLang,
    },
  );
  setRefreshCookie(res, issued.refreshToken, issued.refreshExpiresAt);
  sendSuccess(res, authResponse(issued));
});

export const loginStaff = asyncHandler(async (req, res) => {
  const body = req.body as {
    identifier: string;
    password: string;
    deviceId?: string;
    mfaCode?: string;
    recoveryCode?: string;
  };
  const issued = await staffLogin(
    body.identifier,
    body.password,
    requestContext(req, body.deviceId),
    { code: body.mfaCode, recoveryCode: body.recoveryCode },
  );
  setRefreshCookie(res, issued.refreshToken, issued.refreshExpiresAt);
  sendSuccess(res, authResponse(issued));
});

export const refresh = asyncHandler(async (req, res) => {
  const body = req.body as { refreshToken?: string };
  const token = readRefreshToken(req, body.refreshToken);
  if (!token) {
    throw new AppError({
      code: "AUTH_REFRESH_INVALID",
      message: "Refresh token is required",
      httpStatus: 401,
      logLevel: "debug",
    });
  }
  const issued = await refreshSession(token, requestContext(req));
  setRefreshCookie(res, issued.refreshToken, issued.refreshExpiresAt);
  sendSuccess(res, authResponse(issued));
});

export const logoutCurrent = asyncHandler(async (req, res) => {
  const body = req.body as { refreshToken?: string };
  const token = readRefreshToken(req, body.refreshToken);
  await logout(req.auth ?? null, token);
  clearRefreshCookie(res);
  res.status(204).send();
});

export const logoutEverywhere = asyncHandler(async (req, res) => {
  const revoked = await logoutAll(requireActor(req));
  clearRefreshCookie(res);
  sendSuccess(res, { revoked });
});

export const me = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  sendSuccess(res, {
    user: {
      id: actor.id,
      type: actor.type,
      email: actor.email,
      mobile: actor.mobile,
      name: actor.name,
      roleKeys: actor.roleKeys,
      tenantId: actor.tenantId,
      branchId: actor.branchId,
      status: actor.status,
      mfaEnabled: actor.mfaEnabled,
      capabilities: actor.capabilities,
    },
    sessionId: actor.sessionId,
  });
});

export const startMfaSetup = asyncHandler(async (req, res) => {
  const setup = await beginMfaSetup(requireActor(req));
  res.set("Cache-Control", "no-store");
  sendSuccess(res, setup);
});

export const confirmMfaSetup = asyncHandler(async (req, res) => {
  const body = req.body as { code: string };
  const recoveryCodes = await enableMfa(requireActor(req), body.code);
  res.set("Cache-Control", "no-store");
  sendSuccess(res, {
    recoveryCodes,
    message: "Store these recovery codes securely; they will not be shown again",
  });
});

export const turnOffMfa = asyncHandler(async (req, res) => {
  const body = req.body as { password: string; code?: string; recoveryCode?: string };
  await disableMfa(requireActor(req), body.password, {
    code: body.code,
    recoveryCode: body.recoveryCode,
  });
  clearRefreshCookie(res);
  res.status(204).send();
});

export const sessions = asyncHandler(async (req, res) => {
  const list = await listSessions(requireActor(req));
  sendSuccess(res, { sessions: list });
});

export const revokeSession = asyncHandler(async (req, res) => {
  const sessionId = req.params.sessionId;
  if (!sessionId || Array.isArray(sessionId)) {
    throw new AppError({
      code: "VAL_SCHEMA",
      message: "Session id is required",
      httpStatus: 400,
      logLevel: "warn",
    });
  }
  await revokeOwnSession(requireActor(req), sessionId);
  if (req.auth?.sessionId === sessionId) clearRefreshCookie(res);
  res.status(204).send();
});

export const changeOwnPassword = asyncHandler(async (req, res) => {
  const body = req.body as { currentPassword: string; newPassword: string };
  await changePassword(requireActor(req), body.currentPassword, body.newPassword);
  clearRefreshCookie(res);
  res.status(204).send();
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const body = req.body as { email: string };
  await forgotStaffPassword(body.email, requestContext(req));
  sendSuccess(
    res,
    {
      message: "If an account exists for that email, a reset link will be sent",
    },
    { statusCode: 202 },
  );
});

export const performPasswordReset = asyncHandler(async (req, res) => {
  const body = req.body as { token: string; newPassword: string };
  await resetPassword(body.token, body.newPassword);
  clearRefreshCookie(res);
  res.status(204).send();
});
