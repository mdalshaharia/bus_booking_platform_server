import type { Request, Response } from "express";
import {
  availableSeatsQuerySchema,
  type SeatAvailabilityInput,
  type AvailableSeatsQuery,
} from "@btp/contracts";
import {
  getAvailableTripSeats,
  getPublicTripInventoryContext,
  getTripInventoryContext,
  getTripSeatDetails,
  getTripSeatMap,
  initializeTripInventory,
  setTripSeatAvailability,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

function operatorParams(req: Request): { operatorId: string; tripId: string } {
  return {
    operatorId: req.params.operatorId as string,
    tripId: req.params.tripId as string,
  };
}

export async function initializeInventoryHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const context = await getTripInventoryContext(operatorId, tripId);
  const result = await initializeTripInventory(context);
  sendSuccess(res, { inventory: result }, { statusCode: result.created ? 201 : 200 });
}

export async function getInventoryHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const context = await getTripInventoryContext(operatorId, tripId);
  const map = await getTripSeatMap(context, { operatorView: true });
  sendSuccess(res, map);
}

export async function getSeatMapHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const context = await getTripInventoryContext(operatorId, tripId);
  const map = await getTripSeatMap(context, { operatorView: true });
  sendSuccess(res, map);
}

export async function getAvailableSeatsHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const query = parseQuery(availableSeatsQuerySchema, req.query) as AvailableSeatsQuery;
  const context = await getTripInventoryContext(operatorId, tripId);
  const seats = await getAvailableTripSeats(context, query);
  sendSuccess(res, seats);
}

export async function getSeatDetailsHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const context = await getTripInventoryContext(operatorId, tripId);
  const seat = await getTripSeatDetails(context, req.params.seatKey as string, {
    operatorView: true,
  });
  sendSuccess(res, seat);
}

export async function updateSeatAvailabilityHandler(req: Request, res: Response): Promise<void> {
  const { operatorId, tripId } = operatorParams(req);
  const context = await getTripInventoryContext(operatorId, tripId);
  const seat = await setTripSeatAvailability(
    context,
    req.params.seatKey as string,
    req.body as SeatAvailabilityInput,
    req.auth!.id,
  );
  sendSuccess(res, seat);
}

export async function getPublicSeatMapHandler(req: Request, res: Response): Promise<void> {
  const context = await getPublicTripInventoryContext(req.params.tripId as string);
  const map = await getTripSeatMap(context);
  sendSuccess(res, map);
}

export async function getPublicAvailableSeatsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(availableSeatsQuerySchema, req.query) as AvailableSeatsQuery;
  const context = await getPublicTripInventoryContext(req.params.tripId as string);
  const seats = await getAvailableTripSeats(context, query);
  sendSuccess(res, seats);
}

export async function getPublicSeatDetailsHandler(req: Request, res: Response): Promise<void> {
  const context = await getPublicTripInventoryContext(req.params.tripId as string);
  const seat = await getTripSeatDetails(context, req.params.seatKey as string);
  sendSuccess(res, seat);
}
