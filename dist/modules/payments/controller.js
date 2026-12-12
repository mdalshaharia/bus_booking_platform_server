import { AppError, listPaymentsQuerySchema } from "@btp/contracts";
import { getPayment, getPaymentStatus, initiatePayment, listPayments, processGatewayWebhook, } from "@btp/modules";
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
export async function initiatePaymentHandler(req, res) {
    const payment = await initiatePayment({
        bookingRef: req.params.bookingRef,
        actor: actorOf(req),
        input: req.body,
        idempotencyKey: req.header("idempotency-key"),
        locks: seatHoldLocks,
    });
    sendSuccess(res, { payment });
}
export async function getPaymentHandler(req, res) {
    const payment = await getPayment(req.params.paymentRef, actorOf(req));
    sendSuccess(res, { payment });
}
export async function getPaymentStatusHandler(req, res) {
    const payment = await getPaymentStatus(req.params.paymentRef, actorOf(req), seatHoldLocks);
    sendSuccess(res, { payment });
}
export async function listPaymentsHandler(req, res) {
    const query = parseQuery(listPaymentsQuerySchema, req.query);
    const page = await listPayments(actorOf(req), query);
    sendSuccess(res, {
        payments: page.items,
        pagination: {
            page: page.page,
            limit: page.limit,
            total: page.total,
            totalPages: page.totalPages,
        },
    });
}
export async function gatewayWebhookHandler(req, res) {
    const gateway = req.params.gateway;
    const rawBody = req.rawBody ??
        (Buffer.isBuffer(req.body) ? req.body : undefined);
    if (!rawBody || rawBody.length === 0) {
        throw new AppError({
            code: "VAL_WEBHOOK_BODY",
            message: "Webhook raw body is required",
            httpStatus: 400,
            logLevel: "warn",
        });
    }
    const result = await processGatewayWebhook({
        gateway,
        headers: req.headers,
        rawBody,
    });
    if (!result.signatureValid) {
        throw new AppError({
            code: "AUTH_WEBHOOK_SIGNATURE_INVALID",
            message: "Webhook signature verification failed",
            httpStatus: 401,
            logLevel: "warn",
        });
    }
    sendSuccess(res, { received: true, duplicate: result.duplicate });
}
//# sourceMappingURL=controller.js.map