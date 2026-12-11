import { Router } from "express";
import { paymentParamsSchema } from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireBookingReadCapability } from "../../middleware/auth.js";
import { validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import { getPaymentHandler, getPaymentStatusHandler, listPaymentsHandler } from "./controller.js";

const router = Router({ mergeParams: true });

router.get("/", authenticate, requireBookingReadCapability(), asyncHandler(listPaymentsHandler));

router.get(
  "/:paymentRef/status",
  authenticate,
  validateParams(paymentParamsSchema),
  requireBookingReadCapability(),
  asyncHandler(getPaymentStatusHandler),
);

router.get(
  "/:paymentRef",
  authenticate,
  validateParams(paymentParamsSchema),
  requireBookingReadCapability(),
  asyncHandler(getPaymentHandler),
);

export const paymentsModule: HttpModule = {
  id: "payments",
  basePath: "/payments",
  router,
};
