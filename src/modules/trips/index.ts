import { Router } from "express";
import {
  cancelTripSchema,
  createTripSchema,
  operatorIdParamSchema,
  tripParamsSchema,
  tripStatusBodySchema,
  updateTripSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireCapability, requireTenantAccess } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  cancelTripHandler,
  changeTripStatusHandler,
  createTripHandler,
  getTripHandler,
  listTripsHandler,
  updateTripHandler,
} from "./controller.js";

const router = Router({ mergeParams: true });

router.get(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("trip:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(listTripsHandler),
);

router.post(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("trip:manage"),
  requireTenantAccess("operatorId"),
  validateBody(createTripSchema),
  asyncHandler(createTripHandler),
);

router.get(
  "/:tripId",
  authenticate,
  validateParams(tripParamsSchema),
  requireCapability("trip:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getTripHandler),
);

router.patch(
  "/:tripId",
  authenticate,
  validateParams(tripParamsSchema),
  requireCapability("trip:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateTripSchema),
  asyncHandler(updateTripHandler),
);

router.patch(
  "/:tripId/status",
  authenticate,
  validateParams(tripParamsSchema),
  requireCapability("trip:manage"),
  requireTenantAccess("operatorId"),
  validateBody(tripStatusBodySchema),
  asyncHandler(changeTripStatusHandler),
);

router.post(
  "/:tripId/cancel",
  authenticate,
  validateParams(tripParamsSchema),
  requireCapability("trip:manage"),
  requireTenantAccess("operatorId"),
  validateBody(cancelTripSchema),
  asyncHandler(cancelTripHandler),
);

export const tripsModule: HttpModule = {
  id: "scheduling",
  basePath: "/operators/:operatorId/trips",
  router,
};
