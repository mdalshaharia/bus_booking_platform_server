import type { Request, Response } from "express";
import {
  popularRoutesQuerySchema,
  publicTripParamsSchema,
  searchOperatorsQuerySchema,
  searchRoutesQuerySchema,
  tripSearchQuerySchema,
} from "@btp/contracts";
import {
  getPublicTrip,
  listPopularRoutes,
  listSearchOperators,
  listSearchRoutes,
  searchTrips,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

export async function searchTripsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(tripSearchQuerySchema, req.query);
  const page = await searchTrips(query);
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

export async function searchRoutesHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(searchRoutesQuerySchema, req.query);
  const page = await listSearchRoutes(query);
  sendSuccess(res, {
    routes: page.items,
    pagination: {
      page: page.page,
      limit: page.limit,
      total: page.total,
      totalPages: page.totalPages,
    },
  });
}

export async function popularRoutesHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(popularRoutesQuerySchema, req.query);
  const result = await listPopularRoutes(query);
  sendSuccess(res, result);
}

export async function searchOperatorsHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(searchOperatorsQuerySchema, req.query);
  const page = await listSearchOperators(query);
  sendSuccess(res, {
    operators: page.items,
    pagination: {
      page: page.page,
      limit: page.limit,
      total: page.total,
      totalPages: page.totalPages,
    },
  });
}

export async function getPublicTripHandler(req: Request, res: Response): Promise<void> {
  const params = publicTripParamsSchema.parse(req.params);
  const trip = await getPublicTrip(params.tripId);
  sendSuccess(res, { trip });
}
