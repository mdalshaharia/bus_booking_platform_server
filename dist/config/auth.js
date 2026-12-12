import { generateKeyPairSync, randomBytes } from "node:crypto";
import { env } from "./env.js";
function pem(value) {
    if (!value)
        return null;
    return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}
function loadKeys() {
    const privateKeyPem = pem(env.AUTH_JWT_PRIVATE_KEY);
    const publicKeyPem = pem(env.AUTH_JWT_PUBLIC_KEY);
    if (privateKeyPem && publicKeyPem)
        return { privateKeyPem, publicKeyPem };
    if (privateKeyPem || publicKeyPem) {
        throw new Error("AUTH_JWT_PRIVATE_KEY and AUTH_JWT_PUBLIC_KEY must be provided together");
    }
    if (env.isProduction) {
        throw new Error("AUTH_JWT_PRIVATE_KEY and AUTH_JWT_PUBLIC_KEY are required in production");
    }
    const generated = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    return {
        privateKeyPem: generated.privateKey,
        publicKeyPem: generated.publicKey,
    };
}
function loadMfaKey() {
    const configured = env.AUTH_MFA_ENC_KEY;
    if (configured) {
        const decoded = Buffer.from(configured, "base64");
        if (decoded.length !== 32) {
            throw new Error("AUTH_MFA_ENC_KEY must be a base64-encoded 32-byte key");
        }
        return configured;
    }
    if (env.isProduction)
        throw new Error("AUTH_MFA_ENC_KEY is required in production");
    return randomBytes(32).toString("base64");
}
const keys = loadKeys();
if (env.isProduction && env.AUTH_REFRESH_COOKIE_SECURE === false) {
    throw new Error("AUTH_REFRESH_COOKIE_SECURE must not be false in production");
}
const cookieSecure = env.isProduction || env.AUTH_REFRESH_COOKIE_SECURE === true;
export const authHttpConfig = {
    cookieName: cookieSecure ? "__Host-btp_refresh" : "btp_refresh",
    cookieSecure,
    refreshInBody: env.AUTH_REFRESH_IN_BODY,
    trustedOrigins: env.corsOrigins,
    accessTokenTtlSeconds: env.AUTH_ACCESS_TTL_SECONDS,
    refreshTokenTtlDays: env.AUTH_REFRESH_TTL_DAYS,
};
export const authConfig = {
    issuer: env.AUTH_JWT_ISSUER,
    audienceStaff: "staff",
    audiencePassenger: "pax",
    privateKeyPem: keys.privateKeyPem,
    publicKeyPem: keys.publicKeyPem,
    accessTokenTtlSeconds: env.AUTH_ACCESS_TTL_SECONDS,
    refreshTokenTtlDays: env.AUTH_REFRESH_TTL_DAYS,
    otpTtlSeconds: env.AUTH_OTP_TTL_SECONDS,
    otpMaxAttempts: env.AUTH_OTP_MAX_ATTEMPTS,
    otpWindowMinutes: env.AUTH_OTP_WINDOW_MINUTES,
    otpMaxPerMobile: env.AUTH_OTP_MAX_PER_MOBILE,
    otpMaxPerIp: env.AUTH_OTP_MAX_PER_IP,
    loginMaxFailures: env.AUTH_LOGIN_MAX_FAILURES,
    loginLockMinutes: env.AUTH_LOGIN_LOCK_MINUTES,
    passwordResetTtlMinutes: env.AUTH_PASSWORD_RESET_TTL_MINUTES,
    mfaEncryptionKey: loadMfaKey(),
    mfaIssuer: env.AUTH_MFA_ISSUER,
    mfaEnforce: env.AUTH_MFA_ENFORCE ?? env.isProduction,
    mfaRequiredRoles: ["super_admin", "support", "platform_admin", "owner", "accountant"],
};
//# sourceMappingURL=auth.js.map