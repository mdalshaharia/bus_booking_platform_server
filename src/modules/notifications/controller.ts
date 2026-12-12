import type { Request, Response } from "express";
import { listNotificationsQuerySchema, type ListNotificationsQuery } from "@btp/contracts";
import {
  archiveNotification,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationActor,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

function actorOf(req: Request): NotificationActor {
  const auth = req.auth!;
  return { id: auth.id, type: auth.type };
}

export async function listNotificationsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(listNotificationsQuerySchema, req.query) as ListNotificationsQuery;
  const page = await listNotifications(actorOf(req), query);
  sendSuccess(res, {
    notifications: page.items,
    pagination: {
      page: page.page,
      limit: page.limit,
      total: page.total,
      totalPages: page.totalPages,
    },
  });
}

export async function unreadCountHandler(req: Request, res: Response): Promise<void> {
  const count = await getUnreadNotificationCount(actorOf(req));
  sendSuccess(res, { unreadCount: count });
}

export async function markNotificationReadHandler(req: Request, res: Response): Promise<void> {
  const notification = await markNotificationRead(
    actorOf(req),
    req.params.notificationId as string,
  );
  sendSuccess(res, { notification });
}

export async function markAllNotificationsReadHandler(req: Request, res: Response): Promise<void> {
  const result = await markAllNotificationsRead(actorOf(req));
  sendSuccess(res, result);
}

export async function archiveNotificationHandler(req: Request, res: Response): Promise<void> {
  const notification = await archiveNotification(actorOf(req), req.params.notificationId as string);
  sendSuccess(res, { notification });
}
