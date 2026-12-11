import { Router } from "express";
import {
  bookingParamsSchema,
  cancelBookingSchema,
  createBookingSchema,
  initiatePaymentSchema,
  updateBookingPassengersSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import {
  authenticate,
  requireBookingReadCapability,
  requireHoldCapability,
} from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  cancelBookingHandler,
  createBookingHandler,
  getBookingHandler,
  listBookingsHandler,
  updateBookingPassengersHandler,
} from "./controller.js";
import { initiatePaymentHandler } from "../payments/controller.js";

const router = Router({ mergeParams: true });

router.post(
  "/",
  authenticate,
  requireHoldCapability(),
  validateBody(createBookingSchema),
  asyncHandler(createBookingHandler),
);

router.get("/", authenticate, requireBookingReadCapability(), asyncHandler(listBookingsHandler));

router.get(
  "/:bookingRef",
  authenticate,
  validateParams(bookingParamsSchema),
  requireBookingReadCapability(),
  asyncHandler(getBookingHandler),
);

router.patch(
  "/:bookingRef/passengers",
  authenticate,
  validateParams(bookingParamsSchema),
  requireHoldCapability(),
  validateBody(updateBookingPassengersSchema),
  asyncHandler(updateBookingPassengersHandler),
);

router.post(
  "/:bookingRef/pay",
  authenticate,
  validateParams(bookingParamsSchema),
  requireHoldCapability(),
  validateBody(initiatePaymentSchema),
  asyncHandler(initiatePaymentHandler),
);

router.post(
  "/:bookingRef/cancel",
  authenticate,
  validateParams(bookingParamsSchema),
  requireHoldCapability(),
  validateBody(cancelBookingSchema),
  asyncHandler(cancelBookingHandler),
);

export const bookingsModule: HttpModule = {
  id: "booking",
  basePath: "/bookings",
  router,
};
