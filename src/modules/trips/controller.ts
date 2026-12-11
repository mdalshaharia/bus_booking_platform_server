import type { Request, Response } from "express";
import { tripListQuerySchema, type CreateTripInput, type UpdateTripInput } from "@btp/contracts";
import {
  cancelTrip,
  changeTripStatus,
  createTrip,
  getTrip,
  listTrips,
  updateTrip,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

export async function createTripHandler(req: Request, res: Response): Promise<void> {
  const trip = await createTrip(req.params.operatorId as string, req.body as CreateTripInput);
  sendSuccess(res, { trip }, { statusCode: 201 });
}

export async function listTripsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(tripListQuerySchema, req.query);
  const page = await listTrips(req.params.operatorId as string, query);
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

export async function getTripHandler(req: Request, res: Response): Promise<void> {
  const trip = await getTrip(req.params.operatorId as string, req.params.tripId as string);
  sendSuccess(res, { trip });
}

export async function updateTripHandler(req: Request, res: Response): Promise<void> {
  const trip = await updateTrip(
    req.params.operatorId as string,
    req.params.tripId as string,
    req.body as UpdateTripInput,
  );
  sendSuccess(res, { trip });
}

export async function changeTripStatusHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { status: Parameters<typeof changeTripStatus>[2] };
  const trip = await changeTripStatus(
    req.params.operatorId as string,
    req.params.tripId as string,
    body.status,
  );
  sendSuccess(res, { trip });
}

export async function cancelTripHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { reason?: string };
  const trip = await cancelTrip(
    req.params.operatorId as string,
    req.params.tripId as string,
    req.auth!,
    body.reason,
  );
  sendSuccess(res, { trip });
}
