import type { Request, Response } from "express";
import { AppError, listPaymentsQuerySchema, type ListPaymentsQuery } from "@btp/contracts";
import {
  getPayment,
  getPaymentStatus,
  initiatePayment,
  listPayments,
  processGatewayWebhook,
  type PaymentActor,
} from "@btp/modules";
import { seatHoldLocks } from "../../infra/seat-lock.js";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

function actorOf(req: Request): PaymentActor {
  const auth = req.auth!;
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

export async function initiatePaymentHandler(req: Request, res: Response): Promise<void> {
  const payment = await initiatePayment({
    bookingRef: req.params.bookingRef as string,
    actor: actorOf(req),
    input: req.body,
    idempotencyKey: req.header("idempotency-key"),
    locks: seatHoldLocks,
  });
  sendSuccess(res, { payment });
}

export async function getPaymentHandler(req: Request, res: Response): Promise<void> {
  const payment = await getPayment(req.params.paymentRef as string, actorOf(req));
  sendSuccess(res, { payment });
}

export async function getPaymentStatusHandler(req: Request, res: Response): Promise<void> {
  const payment = await getPaymentStatus(
    req.params.paymentRef as string,
    actorOf(req),
    seatHoldLocks,
  );
  sendSuccess(res, { payment });
}

export async function listPaymentsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(listPaymentsQuerySchema, req.query) as ListPaymentsQuery;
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

export async function gatewayWebhookHandler(req: Request, res: Response): Promise<void> {
  const gateway = req.params.gateway as string;
  const rawBody =
    (req as Request & { rawBody?: Buffer }).rawBody ??
    (Buffer.isBuffer(req.body) ? (req.body as Buffer) : undefined);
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
    headers: req.headers as Record<string, string | string[] | undefined>,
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
