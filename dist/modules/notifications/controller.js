import { listNotificationsQuerySchema } from "@btp/contracts";
import { archiveNotification, getUnreadNotificationCount, listNotifications, markAllNotificationsRead, markNotificationRead, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
function actorOf(req) {
    const auth = req.auth;
    return { id: auth.id, type: auth.type };
}
export async function listNotificationsHandler(req, res) {
    const query = parseQuery(listNotificationsQuerySchema, req.query);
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
export async function unreadCountHandler(req, res) {
    const count = await getUnreadNotificationCount(actorOf(req));
    sendSuccess(res, { unreadCount: count });
}
export async function markNotificationReadHandler(req, res) {
    const notification = await markNotificationRead(actorOf(req), req.params.notificationId);
    sendSuccess(res, { notification });
}
export async function markAllNotificationsReadHandler(req, res) {
    const result = await markAllNotificationsRead(actorOf(req));
    sendSuccess(res, result);
}
export async function archiveNotificationHandler(req, res) {
    const notification = await archiveNotification(actorOf(req), req.params.notificationId);
    sendSuccess(res, { notification });
}
//# sourceMappingURL=controller.js.map