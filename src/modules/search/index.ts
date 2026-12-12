import { Router } from "express";
import { env } from "../../config/env.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { authRateLimit } from "../../middleware/rate-limit.js";
import { validateParams } from "../../middleware/validate.js";
import { publicTripParamsSchema } from "@btp/contracts";
import type { HttpModule } from "../types.js";
import {
  getPublicTripHandler,
  popularRoutesHandler,
  searchOperatorsHandler,
  searchRoutesHandler,
  searchTripsHandler,
} from "./controller.js";

const router = Router();

router.use(
  authRateLimit({
    windowMs: env.SEARCH_RATE_WINDOW_MS,
    limit: env.SEARCH_RATE_MAX,
    keyPrefix: "search",
  }),
);

router.get("/trips", asyncHandler(searchTripsHandler));
router.get("/routes", asyncHandler(searchRoutesHandler));
router.get("/popular-routes", asyncHandler(popularRoutesHandler));
router.get("/operators", asyncHandler(searchOperatorsHandler));

export const searchModule: HttpModule = {
  id: "search",
  basePath: "/search",
  router,
};

const publicTripRouter = Router({ mergeParams: true });

publicTripRouter.use(
  authRateLimit({
    windowMs: env.SEARCH_RATE_WINDOW_MS,
    limit: env.SEARCH_RATE_MAX,
    keyPrefix: "search",
  }),
);

publicTripRouter.get(
  "/:tripId",
  validateParams(publicTripParamsSchema),
  asyncHandler(getPublicTripHandler),
);

export const publicTripModule: HttpModule = {
  id: "search",
  basePath: "/trips",
  router: publicTripRouter,
};
