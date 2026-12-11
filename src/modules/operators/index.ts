import { Router } from "express";
import {
  createOperatorSchema,
  createTenantStaffSchema,
  operatorIdParamSchema,
  operatorStaffParamsSchema,
  operatorStatusSchema,
  updateOperatorSchema,
  updateTenantStaffSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireCapability, requireTenantAccess } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  changeOperatorStatusHandler,
  createOperatorHandler,
  createTenantStaffHandler,
  getOperatorDashboardHandler,
  getOperatorHandler,
  listTenantStaffHandler,
  updateOperatorHandler,
  updateTenantStaffHandler,
} from "./controller.js";

const router = Router();

router.post(
  "/",
  authenticate,
  requireCapability("tenant:approve"),
  validateBody(createOperatorSchema),
  asyncHandler(createOperatorHandler),
);

router.get(
  "/:operatorId",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("tenant:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getOperatorHandler),
);

router.patch(
  "/:operatorId",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("tenant:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateOperatorSchema),
  asyncHandler(updateOperatorHandler),
);

router.patch(
  "/:operatorId/status",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("tenant:approve"),
  validateBody(operatorStatusSchema),
  asyncHandler(changeOperatorStatusHandler),
);

router.get(
  "/:operatorId/dashboard",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("tenant:read"),
  requireTenantAccess("operatorId"),
  asyncHandler(getOperatorDashboardHandler),
);

router.get(
  "/:operatorId/staff",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("user:manage"),
  requireTenantAccess("operatorId"),
  asyncHandler(listTenantStaffHandler),
);

router.post(
  "/:operatorId/staff",
  authenticate,
  validateParams(operatorIdParamSchema),
  requireCapability("user:manage"),
  requireTenantAccess("operatorId"),
  validateBody(createTenantStaffSchema),
  asyncHandler(createTenantStaffHandler),
);

router.patch(
  "/:operatorId/staff/:userId",
  authenticate,
  validateParams(operatorStaffParamsSchema),
  requireCapability("user:manage"),
  requireTenantAccess("operatorId"),
  validateBody(updateTenantStaffSchema),
  asyncHandler(updateTenantStaffHandler),
);

export const operatorsModule: HttpModule = {
  id: "tenancy",
  basePath: "/operators",
  router,
};
