import "dotenv/config";
import { z } from "zod";
const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    SERVICE_NAME: z.string().min(1).default("api"),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    MONGODB_URI: z.string().min(1),
    REDIS_URL: z.string().min(1).default("redis://localhost:6379/0"),
    CORS_ORIGINS: z.string().default("http://localhost:3000"),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    AUTH_JWT_ISSUER: z.string().min(1).default("btp-api"),
    AUTH_JWT_PRIVATE_KEY: z.string().optional(),
    AUTH_JWT_PUBLIC_KEY: z.string().optional(),
    AUTH_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    AUTH_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
    AUTH_REFRESH_COOKIE_SECURE: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => (value === undefined ? undefined : value === "true")),
    AUTH_REFRESH_IN_BODY: z
        .enum(["true", "false"])
        .default("false")
        .transform((value) => value === "true"),
    AUTH_OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
    AUTH_OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    AUTH_OTP_WINDOW_MINUTES: z.coerce.number().int().positive().default(10),
    AUTH_OTP_MAX_PER_MOBILE: z.coerce.number().int().positive().default(3),
    AUTH_OTP_MAX_PER_IP: z.coerce.number().int().positive().default(10),
    AUTH_LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
    AUTH_LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
    AUTH_PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
    AUTH_MFA_ENC_KEY: z.string().optional(),
    AUTH_MFA_ISSUER: z.string().min(1).default("Bus Ticketing Platform"),
    AUTH_MFA_ENFORCE: z
        .enum(["true", "false"])
        .optional()
        .transform((value) => (value === undefined ? undefined : value === "true")),
    AUTH_LOGIN_RATE_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
    AUTH_LOGIN_RATE_MAX: z.coerce.number().int().positive().default(5),
    AUTH_OTP_REQUEST_RATE_WINDOW_MS: z.coerce.number().int().positive().default(600_000),
    AUTH_OTP_REQUEST_RATE_MAX: z.coerce.number().int().positive().default(10),
    AUTH_OTP_VERIFY_RATE_WINDOW_MS: z.coerce.number().int().positive().default(600_000),
    AUTH_OTP_VERIFY_RATE_MAX: z.coerce.number().int().positive().default(20),
    AUTH_REFRESH_RATE_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    AUTH_REFRESH_RATE_MAX: z.coerce.number().int().positive().default(60),
    PAYMENT_WEBHOOK_SECRET: z.string().optional(),
    PAYMENT_ENABLED_GATEWAYS: z.string().default("mock"),
    SEARCH_CACHE_TTL_SEC: z.coerce.number().int().min(0).max(3600).default(30),
    SEARCH_RATE_MAX: z.coerce.number().int().positive().default(60),
    SEARCH_RATE_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
});
const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Invalid environment configuration:\n${details.join("\n")}`);
}
if (parsed.data.NODE_ENV === "production") {
    const gateways = parsed.data.PAYMENT_ENABLED_GATEWAYS.split(",").map((value) => value.trim());
    if (!parsed.data.PAYMENT_WEBHOOK_SECRET || parsed.data.PAYMENT_WEBHOOK_SECRET.length < 16) {
        throw new Error("PAYMENT_WEBHOOK_SECRET must be set (min 16 chars) in production");
    }
    if (gateways.includes("mock")) {
        throw new Error("The mock payment gateway must not be enabled in production");
    }
    const corsOrigins = parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim());
    if (corsOrigins.includes("*")) {
        throw new Error("Wildcard CORS_ORIGINS must not be used in production");
    }
}
export const env = {
    ...parsed.data,
    corsOrigins: parsed.data.CORS_ORIGINS.split(",").map((origin) => origin.trim()),
    isProduction: parsed.data.NODE_ENV === "production",
};
//# sourceMappingURL=env.js.map