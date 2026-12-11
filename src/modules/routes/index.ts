import { Router } from "express";
import {
  createRouteSchema,
  operatorIdParamSchema,
  routeParamsSchema,
  routeStatusBodySchema,
  updateRouteSchema,
  updateRouteStopsSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireCapability, requireTenantAccess } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  createRouteHandler,
  getRouteHandler,
  listRoutesHandler,
  setRouteStatusHandler,
  updateRouteHandler,
  updateRouteStopsHandler,
} from "./controller.js";

const router = Router({ mergeParams: true });

router.get(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("route:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(listRoutesHandler),
);

router.post(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("route:manage"),
  requireTenantAccess("operatorId"),
  validateBody(createRouteSchema),
  asyncHandler(createRouteHandler),
);

router.get(
  "/:routeId",
  authenticate,
  validateParams(routeParamsSchema),
  requireCapability("route:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getRouteHandler),
);

router.patch(
  "/:routeId",
  authenticate,
  validateParams(routeParamsSchema),
  requireCapability("route:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateRouteSchema),
  asyncHandler(updateRouteHandler),
);

router.put(
  "/:routeId/stops",
  authenticate,
  validateParams(routeParamsSchema),
  requireCapability("route:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateRouteStopsSchema),
  asyncHandler(updateRouteStopsHandler),
);

router.patch(
  "/:routeId/status",
  authenticate,
  validateParams(routeParamsSchema),
  requireCapability("route:manage"),
  requireTenantAccess("operatorId"),
  validateBody(routeStatusBodySchema),
  asyncHandler(setRouteStatusHandler),
);

export const routesModule: HttpModule = {
  id: "routing",
  basePath: "/operators/:operatorId/routes",
  router,
};
