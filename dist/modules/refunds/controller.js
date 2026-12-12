import { listRefundsQuerySchema, } from "@btp/contracts";
import { approveRefund, getCancellation, initiateRecoveryRefund, listRefunds, refreshRefund, requestCancellation, retryRefund, } from "@btp/modules";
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
export async function requestCancellationHandler(req, res) {
    const result = await requestCancellation({
        actor: actorOf(req),
        bookingRef: req.params.bookingRef,
        input: req.body,
        idempotencyKey: req.header("idempotency-key"),
        locks: seatHoldLocks,
    });
    sendSuccess(res, {
        booking: result.booking,
        refund: result.refund,
        refundablePoisha: result.refundablePoisha,
        deductionPoisha: result.deductionPoisha,
        policy: result.policy,
    }, { statusCode: result.refund && !result.replayed ? 201 : 200 });
}
export async function getCancellationHandler(req, res) {
    const result = await getCancellation(req.params.bookingRef, actorOf(req));
    sendSuccess(res, result);
}
export async function initiateRecoveryRefundHandler(req, res) {
    const refund = await initiateRecoveryRefund(req.params.bookingRef, actorOf(req), req.body, req.header("idempotency-key"));
    sendSuccess(res, { refund }, { statusCode: 201 });
}
export async function listRefundsHandler(req, res) {
    const query = parseQuery(listRefundsQuerySchema, req.query);
    const page = await listRefunds(actorOf(req), query);
    sendSuccess(res, {
        refunds: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function getRefundHandler(req, res) {
    const refund = await refreshRefund(req.params.refundRef, actorOf(req));
    sendSuccess(res, { refund });
}
export async function approveRefundHandler(req, res) {
    const refund = await approveRefund(req.params.refundRef, actorOf(req), req.body);
    sendSuccess(res, { refund });
}
export async function retryRefundHandler(req, res) {
    const refund = await retryRefund(req.params.refundRef, actorOf(req));
    sendSuccess(res, { refund });
}
//# sourceMappingURL=controller.js.map