import type { Request, Response } from "express";
import {
  listBookingsQuerySchema,
  type CancelBookingInput,
  type CreateBookingInput,
  type ListBookingsQuery,
  type UpdateBookingPassengersInput,
} from "@btp/contracts";
import {
  cancelBooking,
  createBooking,
  getBooking,
  listBookings,
  updateBookingPassengers,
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

export async function createBookingHandler(req: Request, res: Response): Promise<void> {
  const booking = await createBooking({
    actor: actorOf(req),
    input: req.body as CreateBookingInput,
    idempotencyKey: req.header("idempotency-key"),
    locks: seatHoldLocks,
  });
  sendSuccess(res, { booking }, { statusCode: 201 });
}

export async function listBookingsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(listBookingsQuerySchema, req.query) as ListBookingsQuery;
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

export async function getBookingHandler(req: Request, res: Response): Promise<void> {
  const booking = await getBooking(req.params.bookingRef as string, actorOf(req), seatHoldLocks);
  sendSuccess(res, { booking });
}

export async function updateBookingPassengersHandler(req: Request, res: Response): Promise<void> {
  const booking = await updateBookingPassengers(
    req.params.bookingRef as string,
    actorOf(req),
    req.body as UpdateBookingPassengersInput,
    seatHoldLocks,
  );
  sendSuccess(res, { booking });
}

export async function cancelBookingHandler(req: Request, res: Response): Promise<void> {
  const booking = await cancelBooking(
    req.params.bookingRef as string,
    actorOf(req),
    req.body as CancelBookingInput,
    seatHoldLocks,
  );
  sendSuccess(res, { booking });
}
