import { Router } from "express";
import { emptyNotificationBodySchema, notificationParamsSchema } from "@btp/contracts";
import { asyncHandler } from "../../lib/async-handler.js";
import { authenticate } from "../../middleware/auth.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import type { HttpModule } from "../types.js";
import {
  archiveNotificationHandler,
  listNotificationsHandler,
  markAllNotificationsReadHandler,
  markNotificationReadHandler,
  unreadCountHandler,
} from "./controller.js";

const router = Router({ mergeParams: true });

router.get("/", authenticate, asyncHandler(listNotificationsHandler));

router.get("/unread-count", authenticate, asyncHandler(unreadCountHandler));

router.patch(
  "/:notificationId/read",
  authenticate,
  validateParams(notificationParamsSchema),
  validateBody(emptyNotificationBodySchema),
  asyncHandler(markNotificationReadHandler),
);

router.post(
  "/read-all",
  authenticate,
  validateBody(emptyNotificationBodySchema),
  asyncHandler(markAllNotificationsReadHandler),
);

router.delete(
  "/:notificationId",
  authenticate,
  validateParams(notificationParamsSchema),
  asyncHandler(archiveNotificationHandler),
);

export const notificationsModule: HttpModule = {
  id: "notifications",
  basePath: "/notifications",
  router,
};
