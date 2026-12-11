import type { Request, Response } from "express";
import { authHttpConfig } from "../../config/auth.js";

const baseOptions = {
  httpOnly: true,
  secure: authHttpConfig.cookieSecure,
  sameSite: "lax" as const,
  path: "/",
};

export function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(authHttpConfig.cookieName, token, {
    ...baseOptions,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(authHttpConfig.cookieName, baseOptions);
}

export function readRefreshToken(req: Request, bodyToken?: string): string | null {
  const cookies = req.cookies as Record<string, string | undefined>;
  const fromCookie = cookies[authHttpConfig.cookieName];
  if (fromCookie) return fromCookie;
  return bodyToken ?? null;
}
