import { availableSeatsQuerySchema, } from "@btp/contracts";
import { getAvailableTripSeats, getPublicTripInventoryContext, getTripInventoryContext, getTripSeatDetails, getTripSeatMap, initializeTripInventory, setTripSeatAvailability, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
function operatorParams(req) {
    return {
        operatorId: req.params.operatorId,
        tripId: req.params.tripId,
    };
}
export async function initializeInventoryHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const context = await getTripInventoryContext(operatorId, tripId);
    const result = await initializeTripInventory(context);
    sendSuccess(res, { inventory: result }, { statusCode: result.created ? 201 : 200 });
}
export async function getInventoryHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const context = await getTripInventoryContext(operatorId, tripId);
    const map = await getTripSeatMap(context, { operatorView: true });
    sendSuccess(res, map);
}
export async function getSeatMapHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const context = await getTripInventoryContext(operatorId, tripId);
    const map = await getTripSeatMap(context, { operatorView: true });
    sendSuccess(res, map);
}
export async function getAvailableSeatsHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const query = parseQuery(availableSeatsQuerySchema, req.query);
    const context = await getTripInventoryContext(operatorId, tripId);
    const seats = await getAvailableTripSeats(context, query);
    sendSuccess(res, seats);
}
export async function getSeatDetailsHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const context = await getTripInventoryContext(operatorId, tripId);
    const seat = await getTripSeatDetails(context, req.params.seatKey, {
        operatorView: true,
    });
    sendSuccess(res, seat);
}
export async function updateSeatAvailabilityHandler(req, res) {
    const { operatorId, tripId } = operatorParams(req);
    const context = await getTripInventoryContext(operatorId, tripId);
    const seat = await setTripSeatAvailability(context, req.params.seatKey, req.body, req.auth.id);
    sendSuccess(res, seat);
}
export async function getPublicSeatMapHandler(req, res) {
    const context = await getPublicTripInventoryContext(req.params.tripId);
    const map = await getTripSeatMap(context);
    sendSuccess(res, map);
}
export async function getPublicAvailableSeatsHandler(req, res) {
    const query = parseQuery(availableSeatsQuerySchema, req.query);
    const context = await getPublicTripInventoryContext(req.params.tripId);
    const seats = await getAvailableTripSeats(context, query);
    sendSuccess(res, seats);
}
export async function getPublicSeatDetailsHandler(req, res) {
    const context = await getPublicTripInventoryContext(req.params.tripId);
    const seat = await getTripSeatDetails(context, req.params.seatKey);
    sendSuccess(res, seat);
}
//# sourceMappingURL=controller.js.map