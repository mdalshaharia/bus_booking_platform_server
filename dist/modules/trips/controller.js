import { tripListQuerySchema } from "@btp/contracts";
import { cancelTrip, changeTripStatus, createTrip, getTrip, listTrips, updateTrip, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
export async function createTripHandler(req, res) {
    const trip = await createTrip(req.params.operatorId, req.body);
    sendSuccess(res, { trip }, { statusCode: 201 });
}
export async function listTripsHandler(req, res) {
    const query = parseQuery(tripListQuerySchema, req.query);
    const page = await listTrips(req.params.operatorId, query);
    sendSuccess(res, {
        trips: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function getTripHandler(req, res) {
    const trip = await getTrip(req.params.operatorId, req.params.tripId);
    sendSuccess(res, { trip });
}
export async function updateTripHandler(req, res) {
    const trip = await updateTrip(req.params.operatorId, req.params.tripId, req.body);
    sendSuccess(res, { trip });
}
export async function changeTripStatusHandler(req, res) {
    const body = req.body;
    const trip = await changeTripStatus(req.params.operatorId, req.params.tripId, body.status);
    sendSuccess(res, { trip });
}
export async function cancelTripHandler(req, res) {
    const body = req.body;
    const trip = await cancelTrip(req.params.operatorId, req.params.tripId, req.auth, body.reason);
    sendSuccess(res, { trip });
}
//# sourceMappingURL=controller.js.map