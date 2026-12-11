import { Router } from "express";
import { asyncHandler } from "../../lib/async-handler.js";
import type { HttpModule } from "../types.js";
import { gatewayWebhookHandler } from "../payments/controller.js";

const router = Router({ mergeParams: true });

router.post("/:gateway", asyncHandler(gatewayWebhookHandler));

export const webhooksModule: HttpModule = {
  id: "payments",
  basePath: "/webhooks",
  router,
};
