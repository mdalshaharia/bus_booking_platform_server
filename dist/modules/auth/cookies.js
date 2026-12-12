import { authHttpConfig } from "../../config/auth.js";
const baseOptions = {
    httpOnly: true,
    secure: authHttpConfig.cookieSecure,
    sameSite: "lax",
    path: "/",
};
export function setRefreshCookie(res, token, expiresAt) {
    res.cookie(authHttpConfig.cookieName, token, {
        ...baseOptions,
        maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
    });
}
export function clearRefreshCookie(res) {
    res.clearCookie(authHttpConfig.cookieName, baseOptions);
}
export function readRefreshToken(req, bodyToken) {
    const cookies = req.cookies;
    const fromCookie = cookies[authHttpConfig.cookieName];
    if (fromCookie)
        return fromCookie;
    return bodyToken ?? null;
}
//# sourceMappingURL=cookies.js.map