import { Router } from "express";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  logoutSchema,
  mfaDisableSchema,
  mfaEnableSchema,
  passengerOtpRequestSchema,
  passengerOtpVerifySchema,
  refreshTokenSchema,
  resetPasswordSchema,
  sessionIdParamSchema,
  staffLoginSchema,
} from "@btp/contracts";
import { env } from "../../config/env.js";
import { authenticate } from "../../middleware/auth.js";
import { requireTrustedOrigin } from "../../middleware/origin.js";
import { authRateLimit } from "../../middleware/rate-limit.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import { authHttpConfig } from "../../config/auth.js";
import {
  changeOwnPassword,
  confirmMfaSetup,
  startMfaSetup,
  turnOffMfa,
  forgotPassword,
  loginStaff,
  logoutCurrent,
  logoutEverywhere,
  me,
  performPasswordReset,
  refresh,
  requestOtp,
  revokeSession,
  sessions,
  verifyOtp,
} from "./controller.js";

const loginLimiter = authRateLimit({
  windowMs: env.AUTH_LOGIN_RATE_WINDOW_MS,
  limit: env.AUTH_LOGIN_RATE_MAX,
  keyPrefix: "login",
});
const otpRequestLimiter = authRateLimit({
  windowMs: env.AUTH_OTP_REQUEST_RATE_WINDOW_MS,
  limit: env.AUTH_OTP_REQUEST_RATE_MAX,
  keyPrefix: "otp-request",
});
const otpVerifyLimiter = authRateLimit({
  windowMs: env.AUTH_OTP_VERIFY_RATE_WINDOW_MS,
  limit: env.AUTH_OTP_VERIFY_RATE_MAX,
  keyPrefix: "otp-verify",
});
const refreshLimiter = authRateLimit({
  windowMs: env.AUTH_REFRESH_RATE_WINDOW_MS,
  limit: env.AUTH_REFRESH_RATE_MAX,
  keyPrefix: "refresh",
});
const passwordLimiter = authRateLimit({
  windowMs: env.AUTH_LOGIN_RATE_WINDOW_MS,
  limit: env.AUTH_LOGIN_RATE_MAX,
  keyPrefix: "password",
});

const trustedOrigin = requireTrustedOrigin(authHttpConfig.trustedOrigins);

export const authRouter = Router();

authRouter.post(
  "/passenger/otp/request",
  otpRequestLimiter,
  validateBody(passengerOtpRequestSchema),
  requestOtp,
);
authRouter.post(
  "/passenger/otp/verify",
  otpVerifyLimiter,
  validateBody(passengerOtpVerifySchema),
  verifyOtp,
);
authRouter.post("/staff/login", loginLimiter, validateBody(staffLoginSchema), loginStaff);
authRouter.post(
  "/refresh",
  refreshLimiter,
  trustedOrigin,
  validateBody(refreshTokenSchema),
  refresh,
);
authRouter.post("/logout", trustedOrigin, validateBody(logoutSchema), logoutCurrent);
authRouter.post("/logout-all", authenticate, logoutEverywhere);
authRouter.get("/me", authenticate, me);
authRouter.get("/sessions", authenticate, sessions);
authRouter.delete(
  "/sessions/:sessionId",
  authenticate,
  validateParams(sessionIdParamSchema),
  revokeSession,
);
authRouter.post("/mfa/setup", authenticate, passwordLimiter, startMfaSetup);
authRouter.post(
  "/mfa/enable",
  authenticate,
  passwordLimiter,
  validateBody(mfaEnableSchema),
  confirmMfaSetup,
);
authRouter.post(
  "/mfa/disable",
  authenticate,
  passwordLimiter,
  validateBody(mfaDisableSchema),
  turnOffMfa,
);
authRouter.post(
  "/password/change",
  authenticate,
  passwordLimiter,
  validateBody(changePasswordSchema),
  changeOwnPassword,
);
authRouter.post(
  "/password/forgot",
  passwordLimiter,
  validateBody(forgotPasswordSchema),
  forgotPassword,
);
authRouter.post(
  "/password/reset",
  passwordLimiter,
  validateBody(resetPasswordSchema),
  performPasswordReset,
);
