import type { RequestHandler } from "express";
import {
  canAccessTenant,
  getActorFromAccess,
  hasCapability,
  verifyAccessToken,
  type AuthActor,
  type SubjectType,
} from "@btp/modules";
import { AppError } from "../lib/errors.js";

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthActor;
  }
}

function authError(code: string, message: string, httpStatus = 401, details?: unknown): AppError {
  return new AppError({ code, message, httpStatus, details, logLevel: "debug" });
}

export const authenticate: RequestHandler = (req, _res, next) => {
  void (async () => {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) {
      throw authError("AUTH_TOKEN_MISSING", "Access token is required");
    }
    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      throw authError("AUTH_TOKEN_MISSING", "Access token is required");
    }

    const claims = verifyAccessToken(token);
    req.auth = await getActorFromAccess(claims);
    next();
  })().catch(next);
};

export function requireSubjectType(type: SubjectType): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(authError("AUTH_TOKEN_MISSING", "Access token is required"));
      return;
    }
    if (req.auth.type !== type) {
      next(
        authError("AUTHZ_FORBIDDEN", "This endpoint is not available for this account type", 403),
      );
      return;
    }
    next();
  };
}

export function requireCapability(...required: string[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(authError("AUTH_TOKEN_MISSING", "Access token is required"));
      return;
    }
    if (!hasCapability(req.auth.capabilities, required)) {
      next(
        authError("AUTHZ_FORBIDDEN", "You do not have permission for this action", 403, {
          required,
        }),
      );
      return;
    }
    next();
  };
}

export function requireHoldCapability(): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(authError("AUTH_TOKEN_MISSING", "Access token is required"));
      return;
    }
    const required = req.auth.type === "passenger" ? "booking:own" : "counter:sell";
    if (!hasCapability(req.auth.capabilities, required)) {
      next(
        authError("AUTHZ_FORBIDDEN", "You do not have permission for this action", 403, {
          required,
        }),
      );
      return;
    }
    next();
  };
}

export function requireBookingReadCapability(): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(authError("AUTH_TOKEN_MISSING", "Access token is required"));
      return;
    }
    const required = req.auth.type === "passenger" ? "booking:own" : "booking:read";
    if (!hasCapability(req.auth.capabilities, required)) {
      next(
        authError("AUTHZ_FORBIDDEN", "You do not have permission for this action", 403, {
          required,
        }),
      );
      return;
    }
    next();
  };
}

export function requireTenantAccess(param = "operatorId"): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(authError("AUTH_TOKEN_MISSING", "Access token is required"));
      return;
    }
    const tenantId = req.params[param];
    if (!tenantId || Array.isArray(tenantId)) {
      next(authError("VAL_SCHEMA", "Tenant identifier is required", 400));
      return;
    }
    const allowed = canAccessTenant(
      {
        roleKeys: req.auth.roleKeys,
        tenantId: req.auth.tenantId,
        branchId: req.auth.branchId,
      },
      tenantId,
    );
    if (!allowed) {
      next(authError("NF_OPERATOR", "Operator not found", 404));
      return;
    }
    next();
  };
}
