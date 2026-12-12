import { Router } from "express";
import { approveRefundSchema, refundParamsSchema, retryRefundSchema } from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  approveRefundHandler,
  getRefundHandler,
  listRefundsHandler,
  retryRefundHandler,
} from "./controller.js";

const router = Router({ mergeParams: true });

router.get("/", authenticate, asyncHandler(listRefundsHandler));

router.get(
  "/:refundRef",
  authenticate,
  validateParams(refundParamsSchema),
  asyncHandler(getRefundHandler),
);

router.post(
  "/:refundRef/approve",
  authenticate,
  validateParams(refundParamsSchema),
  validateBody(approveRefundSchema),
  asyncHandler(approveRefundHandler),
);

router.post(
  "/:refundRef/retry",
  authenticate,
  validateParams(refundParamsSchema),
  validateBody(retryRefundSchema),
  asyncHandler(retryRefundHandler),
);

export const refundsModule: HttpModule = {
  id: "refunds",
  basePath: "/refunds",
  router,
};
