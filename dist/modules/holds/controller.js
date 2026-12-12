import { listMyHoldsQuerySchema, } from "@btp/contracts";
import { acquireSeatHold, extendSeatHold, getSeatHold, getTripHoldContext, listMySeatHolds, releaseSeatHold, } from "@btp/modules";
import { seatHoldLocks } from "../../infra/seat-lock.js";
import { AppError } from "../../lib/errors.js";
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
    };
}
export async function acquireSeatHoldHandler(req, res) {
    const actor = actorOf(req);
    const context = await getTripHoldContext(req.params.tripId);
    const hold = await acquireSeatHold({
        context,
        actor,
        input: req.body,
        idempotencyKey: req.header("idempotency-key"),
        locks: seatHoldLocks,
    });
    let stillOpen = true;
    try {
        const fresh = await getTripHoldContext(req.params.tripId);
        const now = Date.now();
        stillOpen =
            fresh.status === "open" &&
                now >= fresh.salesOpenAt.getTime() &&
                now < fresh.onlineSalesCutoffAt.getTime();
    }
    catch {
        stillOpen = true;
    }
    if (!stillOpen) {
        await releaseSeatHold(hold.holdRef, actor, seatHoldLocks).catch(() => undefined);
        throw new AppError({
            code: "CONFLICT_TRIP_NOT_OPEN",
            message: "Seats can only be held for a trip that is open for sale",
            httpStatus: 409,
            logLevel: "warn",
        });
    }
    sendSuccess(res, hold, { statusCode: 201 });
}
export async function listMyHoldsHandler(req, res) {
    const query = parseQuery(listMyHoldsQuerySchema, req.query);
    const holds = await listMySeatHolds(actorOf(req), { tripId: query.tripId }, seatHoldLocks);
    sendSuccess(res, { holds });
}
export async function getHoldHandler(req, res) {
    const hold = await getSeatHold(req.params.holdRef, actorOf(req), seatHoldLocks);
    sendSuccess(res, hold);
}
export async function releaseHoldHandler(req, res) {
    const hold = await releaseSeatHold(req.params.holdRef, actorOf(req), seatHoldLocks);
    sendSuccess(res, hold);
}
export async function extendHoldHandler(req, res) {
    const hold = await extendSeatHold(req.params.holdRef, actorOf(req), seatHoldLocks);
    sendSuccess(res, hold);
}
//# sourceMappingURL=controller.js.map