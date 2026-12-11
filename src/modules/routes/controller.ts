import type { Request, Response } from "express";
import { routeListQuerySchema, type CreateRouteInput, type UpdateRouteInput } from "@btp/contracts";
import {
  createRoute,
  getRoute,
  listRoutes,
  setRouteStatus,
  updateRoute,
  updateRouteStops,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

export async function createRouteHandler(req: Request, res: Response): Promise<void> {
  const route = await createRoute(req.params.operatorId as string, req.body as CreateRouteInput);
  sendSuccess(res, { route }, { statusCode: 201 });
}

export async function listRoutesHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(routeListQuerySchema, req.query);
  const page = await listRoutes(req.params.operatorId as string, query);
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

export async function getRouteHandler(req: Request, res: Response): Promise<void> {
  const route = await getRoute(req.params.operatorId as string, req.params.routeId as string);
  sendSuccess(res, { route });
}

export async function updateRouteHandler(req: Request, res: Response): Promise<void> {
  const route = await updateRoute(
    req.params.operatorId as string,
    req.params.routeId as string,
    req.body as UpdateRouteInput,
  );
  sendSuccess(res, { route });
}

export async function updateRouteStopsHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { stops: Parameters<typeof updateRouteStops>[2] };
  const route = await updateRouteStops(
    req.params.operatorId as string,
    req.params.routeId as string,
    body.stops,
  );
  sendSuccess(res, { route });
}

export async function setRouteStatusHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { status: "active" | "inactive" };
  const route = await setRouteStatus(
    req.params.operatorId as string,
    req.params.routeId as string,
    body.status,
  );
  sendSuccess(res, { route });
}
