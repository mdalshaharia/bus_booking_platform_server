import { Router } from "express";
import {
  initializeTripInventorySchema,
  inventoryParamsSchema,
  publicTripInventoryParamsSchema,
  publicTripSeatParamsSchema,
  seatAvailabilityBodySchema,
  tripSeatParamsSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireCapability, requireTenantAccess } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  getAvailableSeatsHandler,
  getInventoryHandler,
  getPublicAvailableSeatsHandler,
  getPublicSeatDetailsHandler,
  getPublicSeatMapHandler,
  getSeatDetailsHandler,
  getSeatMapHandler,
  initializeInventoryHandler,
  updateSeatAvailabilityHandler,
} from "./controller.js";

const operatorRouter = Router({ mergeParams: true });

operatorRouter.post(
  "/:tripId/inventory/initialize",
  authenticate,
  validateParams(inventoryParamsSchema),
  requireCapability("inventory:block"),
  requireTenantAccess("operatorId"),
  validateBody(initializeTripInventorySchema),
  asyncHandler(initializeInventoryHandler),
);

operatorRouter.get(
  "/:tripId/inventory",
  authenticate,
  validateParams(inventoryParamsSchema),
  requireCapability("inventory:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getInventoryHandler),
);

operatorRouter.get(
  "/:tripId/seatmap",
  authenticate,
  validateParams(inventoryParamsSchema),
  requireCapability("inventory:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getSeatMapHandler),
);

operatorRouter.get(
  "/:tripId/seats/available",
  authenticate,
  validateParams(inventoryParamsSchema),
  requireCapability("inventory:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getAvailableSeatsHandler),
);

operatorRouter.get(
  "/:tripId/seats/:seatKey",
  authenticate,
  validateParams(tripSeatParamsSchema),
  requireCapability("inventory:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getSeatDetailsHandler),
);

operatorRouter.patch(
  "/:tripId/seats/:seatKey",
  authenticate,
  validateParams(tripSeatParamsSchema),
  requireCapability("inventory:block"),
  requireTenantAccess("operatorId"),
  validateBody(seatAvailabilityBodySchema),
  asyncHandler(updateSeatAvailabilityHandler),
);

const publicRouter = Router({ mergeParams: true });

publicRouter.get(
  "/:tripId/seatmap",
  validateParams(publicTripInventoryParamsSchema),
  asyncHandler(getPublicSeatMapHandler),
);

publicRouter.get(
  "/:tripId/seats/available",
  validateParams(publicTripInventoryParamsSchema),
  asyncHandler(getPublicAvailableSeatsHandler),
);

publicRouter.get(
  "/:tripId/seats/:seatKey",
  validateParams(publicTripSeatParamsSchema),
  asyncHandler(getPublicSeatDetailsHandler),
);

export const seatsModule: HttpModule = {
  id: "inventory",
  basePath: "/operators/:operatorId/trips",
  router: operatorRouter,
};

export const publicSeatsModule: HttpModule = {
  id: "inventory",
  basePath: "/trips",
  router: publicRouter,
};
