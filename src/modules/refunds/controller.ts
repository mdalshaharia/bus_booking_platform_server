import type { Request, Response } from "express";
import {
  listRefundsQuerySchema,
  type ApproveRefundInput,
  type CancelBookingInput,
  type InitiateRefundInput,
  type ListRefundsQuery,
} from "@btp/contracts";
import {
  approveRefund,
  getCancellation,
  initiateRecoveryRefund,
  listRefunds,
  refreshRefund,
  requestCancellation,
  retryRefund,
  type BookingActor,
} from "@btp/modules";
import { seatHoldLocks } from "../../infra/seat-lock.js";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

function actorOf(req: Request): BookingActor {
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

export async function requestCancellationHandler(req: Request, res: Response): Promise<void> {
  const result = await requestCancellation({
    actor: actorOf(req),
    bookingRef: req.params.bookingRef as string,
    input: req.body as CancelBookingInput,
    idempotencyKey: req.header("idempotency-key"),
    locks: seatHoldLocks,
  });
  sendSuccess(
    res,
    {
      booking: result.booking,
      refund: result.refund,
      refundablePoisha: result.refundablePoisha,
      deductionPoisha: result.deductionPoisha,
      policy: result.policy,
    },
    { statusCode: result.refund && !result.replayed ? 201 : 200 },
  );
}

export async function getCancellationHandler(req: Request, res: Response): Promise<void> {
  const result = await getCancellation(req.params.bookingRef as string, actorOf(req));
  sendSuccess(res, result);
}

export async function initiateRecoveryRefundHandler(req: Request, res: Response): Promise<void> {
  const refund = await initiateRecoveryRefund(
    req.params.bookingRef as string,
    actorOf(req),
    req.body as InitiateRefundInput,
    req.header("idempotency-key"),
  );
  sendSuccess(res, { refund }, { statusCode: 201 });
}

export async function listRefundsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(listRefundsQuerySchema, req.query) as ListRefundsQuery;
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

export async function getRefundHandler(req: Request, res: Response): Promise<void> {
  const refund = await refreshRefund(req.params.refundRef as string, actorOf(req));
  sendSuccess(res, { refund });
}

export async function approveRefundHandler(req: Request, res: Response): Promise<void> {
  const refund = await approveRefund(
    req.params.refundRef as string,
    actorOf(req),
    req.body as ApproveRefundInput,
  );
  sendSuccess(res, { refund });
}

export async function retryRefundHandler(req: Request, res: Response): Promise<void> {
  const refund = await retryRefund(req.params.refundRef as string, actorOf(req));
  sendSuccess(res, { refund });
}
