import { routeListQuerySchema } from "@btp/contracts";
import { createRoute, getRoute, listRoutes, setRouteStatus, updateRoute, updateRouteStops, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
export async function createRouteHandler(req, res) {
    const route = await createRoute(req.params.operatorId, req.body);
    sendSuccess(res, { route }, { statusCode: 201 });
}
export async function listRoutesHandler(req, res) {
    const query = parseQuery(routeListQuerySchema, req.query);
    const page = await listRoutes(req.params.operatorId, query);
    sendSuccess(res, {
        routes: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function getRouteHandler(req, res) {
    const route = await getRoute(req.params.operatorId, req.params.routeId);
    sendSuccess(res, { route });
}
export async function updateRouteHandler(req, res) {
    const route = await updateRoute(req.params.operatorId, req.params.routeId, req.body);
    sendSuccess(res, { route });
}
export async function updateRouteStopsHandler(req, res) {
    const body = req.body;
    const route = await updateRouteStops(req.params.operatorId, req.params.routeId, body.stops);
    sendSuccess(res, { route });
}
export async function setRouteStatusHandler(req, res) {
    const body = req.body;
    const route = await setRouteStatus(req.params.operatorId, req.params.routeId, body.status);
    sendSuccess(res, { route });
}
//# sourceMappingURL=controller.js.map