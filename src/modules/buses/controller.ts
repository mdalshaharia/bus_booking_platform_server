import type { Request, Response } from "express";
import { busListQuerySchema, type CreateBusInput, type UpdateBusInput } from "@btp/contracts";
import {
  assignBusLayout,
  createBus,
  getBus,
  listBuses,
  setBusStatus,
  updateBus,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
import { parseQuery } from "../../middleware/validate.js";

export async function createBusHandler(req: Request, res: Response): Promise<void> {
  const bus = await createBus(req.params.operatorId as string, req.body as CreateBusInput);
  sendSuccess(res, { bus }, { statusCode: 201 });
}

export async function listBusesHandler(req: Request, res: Response): Promise<void> {
  const query = parseQuery(busListQuerySchema, req.query);
  const page = await listBuses(req.params.operatorId as string, query);
  sendSuccess(res, {
    buses: page.items,
    pagination: {
      page: page.page,
      limit: page.limit,
      total: page.total,
      totalPages: page.totalPages,
    },
  });
}

export async function getBusHandler(req: Request, res: Response): Promise<void> {
  const bus = await getBus(req.params.operatorId as string, req.params.busId as string);
  sendSuccess(res, { bus });
}

export async function updateBusHandler(req: Request, res: Response): Promise<void> {
  const bus = await updateBus(
    req.params.operatorId as string,
    req.params.busId as string,
    req.body as UpdateBusInput,
  );
  sendSuccess(res, { bus });
}

export async function setBusStatusHandler(req: Request, res: Response): Promise<void> {
  const bus = await setBusStatus(
    req.params.operatorId as string,
    req.params.busId as string,
    (req.body as { status: "active" | "maintenance" | "retired" }).status,
  );
  sendSuccess(res, { bus });
}

export async function assignBusLayoutHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { layoutVersionId: string };
  const bus = await assignBusLayout(
    req.params.operatorId as string,
    req.params.busId as string,
    body.layoutVersionId,
  );
  sendSuccess(res, { bus });
}
