import { Router } from "express";
import {
  assignBusLayoutSchema,
  busParamsSchema,
  busStatusSchemaBody,
  createBusSchema,
  operatorIdParamSchema,
  updateBusSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireCapability, requireTenantAccess } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  assignBusLayoutHandler,
  createBusHandler,
  getBusHandler,
  listBusesHandler,
  setBusStatusHandler,
  updateBusHandler,
} from "./controller.js";

const router = Router({ mergeParams: true });

router.get(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("fleet:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(listBusesHandler),
);

router.post(
  "/",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("fleet:manage"),
  requireTenantAccess("operatorId"),
  validateBody(createBusSchema),
  asyncHandler(createBusHandler),
);

router.get(
  "/:busId",
  authenticate,
  validateParams(busParamsSchema),
  requireCapability("fleet:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getBusHandler),
);

router.patch(
  "/:busId",
  authenticate,
  validateParams(busParamsSchema),
  requireCapability("fleet:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateBusSchema),
  asyncHandler(updateBusHandler),
);

router.patch(
  "/:busId/status",
  authenticate,
  validateParams(busParamsSchema),
  requireCapability("fleet:manage"),
  requireTenantAccess("operatorId"),
  validateBody(busStatusSchemaBody),
  asyncHandler(setBusStatusHandler),
);

router.put(
  "/:busId/layout",
  authenticate,
  validateParams(busParamsSchema),
  requireCapability("layout:manage"),
  requireTenantAccess("operatorId"),
  validateBody(assignBusLayoutSchema),
  asyncHandler(assignBusLayoutHandler),
);

export const busesModule: HttpModule = {
  id: "fleet",
  basePath: "/operators/:operatorId/buses",
  router,
};
