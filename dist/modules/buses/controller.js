import { busListQuerySchema } from "@btp/contracts";
import { assignBusLayout, createBus, getBus, listBuses, setBusStatus, updateBus, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
export async function createBusHandler(req, res) {
    const bus = await createBus(req.params.operatorId, req.body);
    sendSuccess(res, { bus }, { statusCode: 201 });
}
export async function listBusesHandler(req, res) {
    const query = parseQuery(busListQuerySchema, req.query);
    const page = await listBuses(req.params.operatorId, query);
    sendSuccess(res, {
        buses: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function getBusHandler(req, res) {
    const bus = await getBus(req.params.operatorId, req.params.busId);
    sendSuccess(res, { bus });
}
export async function updateBusHandler(req, res) {
    const bus = await updateBus(req.params.operatorId, req.params.busId, req.body);
    sendSuccess(res, { bus });
}
export async function setBusStatusHandler(req, res) {
    const bus = await setBusStatus(req.params.operatorId, req.params.busId, req.body.status);
    sendSuccess(res, { bus });
}
export async function assignBusLayoutHandler(req, res) {
    const body = req.body;
    const bus = await assignBusLayout(req.params.operatorId, req.params.busId, body.layoutVersionId);
    sendSuccess(res, { bus });
}
//# sourceMappingURL=controller.js.map