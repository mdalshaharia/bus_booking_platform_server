import { listBookingsQuerySchema, } from "@btp/contracts";
import { cancelBooking, createBooking, getBooking, listBookings, updateBookingPassengers, } from "@btp/modules";
import { seatHoldLocks } from "../../infra/seat-lock.js";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";
function actorOf(req) {
    const auth = req.auth;
    return {
        id: auth.id,
        type: auth.type,
        roleKeys: auth.roleKeys,
        tenantId: auth.tenantId,
        branchId: auth.branchId,
        sessionId: auth.sessionId,
        capabilities: auth.capabilities,
    };
}
export async function createBookingHandler(req, res) {
    const booking = await createBooking({
        actor: actorOf(req),
        input: req.body,
        idempotencyKey: req.header("idempotency-key"),
        locks: seatHoldLocks,
    });
    sendSuccess(res, { booking }, { statusCode: 201 });
}
export async function listBookingsHandler(req, res) {
    const query = parseQuery(listBookingsQuerySchema, req.query);
    const page = await listBookings(actorOf(req), query, seatHoldLocks);
    sendSuccess(res, {
        bookings: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function getBookingHandler(req, res) {
    const booking = await getBooking(req.params.bookingRef, actorOf(req), seatHoldLocks);
    sendSuccess(res, { booking });
}
export async function updateBookingPassengersHandler(req, res) {
    const booking = await updateBookingPassengers(req.params.bookingRef, actorOf(req), req.body, seatHoldLocks);
    sendSuccess(res, { booking });
}
export async function cancelBookingHandler(req, res) {
    const booking = await cancelBooking(req.params.bookingRef, actorOf(req), req.body, seatHoldLocks);
    sendSuccess(res, { booking });
}
//# sourceMappingURL=controller.js.map