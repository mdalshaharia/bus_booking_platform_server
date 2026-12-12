import { Router } from "express";
import { asyncHandler } from "../../lib/async-handler.js";
import { gatewayWebhookHandler } from "../payments/controller.js";
const router = Router({ mergeParams: true });
router.post("/:gateway", asyncHandler(gatewayWebhookHandler));
export const webhooksModule = {
    id: "payments",
    basePath: "/webhooks",
    router,
};
//# sourceMappingURL=index.js.map