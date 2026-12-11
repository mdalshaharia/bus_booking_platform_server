import type { Request, Response } from "express";
import {
  type CreateOperatorInput,
  type CreateTenantStaffInput,
  type OperatorStatusInput,
  type UpdateOperatorInput,
  type UpdateTenantStaffInput,
} from "@btp/contracts";
import {
  changeOperatorStatus,
  createOperator,
  createTenantStaff,
  getOperator,
  getOperatorDashboard,
  listTenantStaff,
  updateOperator,
  updateTenantStaff,
} from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";

export async function createOperatorHandler(req: Request, res: Response): Promise<void> {
  const operator = await createOperator(req.auth!, req.body as CreateOperatorInput);
  sendSuccess(res, { operator }, { statusCode: 201 });
}

export async function getOperatorHandler(req: Request, res: Response): Promise<void> {
  const operator = await getOperator(req.params.operatorId as string);
  sendSuccess(res, { operator });
}

export async function updateOperatorHandler(req: Request, res: Response): Promise<void> {
  const operator = await updateOperator(
    req.params.operatorId as string,
    req.body as UpdateOperatorInput,
  );
  sendSuccess(res, { operator });
}

export async function changeOperatorStatusHandler(req: Request, res: Response): Promise<void> {
  const operator = await changeOperatorStatus(
    req.auth!,
    req.params.operatorId as string,
    req.body as OperatorStatusInput,
  );
  sendSuccess(res, { operator });
}

export async function getOperatorDashboardHandler(req: Request, res: Response): Promise<void> {
  const dashboard = await getOperatorDashboard(req.params.operatorId as string);
  sendSuccess(res, { dashboard });
}

export async function listTenantStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await listTenantStaff(req.params.operatorId as string);
  sendSuccess(res, { staff });
}

export async function createTenantStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await createTenantStaff(
    req.params.operatorId as string,
    req.body as CreateTenantStaffInput,
  );
  sendSuccess(res, { staff }, { statusCode: 201 });
}

export async function updateTenantStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await updateTenantStaff(
    req.params.operatorId as string,
    req.params.userId as string,
    req.body as UpdateTenantStaffInput,
  );
  sendSuccess(res, { staff });
}
