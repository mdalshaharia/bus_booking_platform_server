import { Router } from "express";
import {
  acquireSeatHoldSchema,
  extendSeatHoldSchema,
  holdParamsSchema,
  publicTripInventoryParamsSchema,
} from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate, requireHoldCapability } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  acquireSeatHoldHandler,
  extendHoldHandler,
  getHoldHandler,
  listMyHoldsHandler,
  releaseHoldHandler,
} from "./controller.js";

const tripHoldsRouter = Router({ mergeParams: true });

tripHoldsRouter.post(
  "/:tripId/holds",
  authenticate,
  validateParams(publicTripInventoryParamsSchema),
  requireHoldCapability(),
  validateBody(acquireSeatHoldSchema),
  asyncHandler(acquireSeatHoldHandler),
);

const holdsRouter = Router({ mergeParams: true });

holdsRouter.get("/", authenticate, asyncHandler(listMyHoldsHandler));

holdsRouter.get(
  "/:holdRef",
  authenticate,
  validateParams(holdParamsSchema),
  asyncHandler(getHoldHandler),
);

holdsRouter.delete(
  "/:holdRef",
  authenticate,
  validateParams(holdParamsSchema),
  requireHoldCapability(),
  asyncHandler(releaseHoldHandler),
);

holdsRouter.post(
  "/:holdRef/extend",
  authenticate,
  validateParams(holdParamsSchema),
  requireHoldCapability(),
  validateBody(extendSeatHoldSchema),
  asyncHandler(extendHoldHandler),
);

export const tripHoldsModule: HttpModule = {
  id: "inventory",
  basePath: "/trips",
  router: tripHoldsRouter,
};

export const holdsModule: HttpModule = {
  id: "inventory",
  basePath: "/holds",
  router: holdsRouter,
};
