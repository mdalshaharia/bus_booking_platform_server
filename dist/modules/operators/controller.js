import { changeOperatorStatus, createOperator, createTenantStaff, getOperator, getOperatorDashboard, listTenantStaff, updateOperator, updateTenantStaff, } from "@btp/modules";
import { sendSuccess } from "../../lib/response.js";
export async function createOperatorHandler(req, res) {
    const operator = await createOperator(req.auth, req.body);
    sendSuccess(res, { operator }, { statusCode: 201 });
}
export async function getOperatorHandler(req, res) {
    const operator = await getOperator(req.params.operatorId);
    sendSuccess(res, { operator });
}
export async function updateOperatorHandler(req, res) {
    const operator = await updateOperator(req.params.operatorId, req.body);
    sendSuccess(res, { operator });
}
export async function changeOperatorStatusHandler(req, res) {
    const operator = await changeOperatorStatus(req.auth, req.params.operatorId, req.body);
    sendSuccess(res, { operator });
}
export async function getOperatorDashboardHandler(req, res) {
    const dashboard = await getOperatorDashboard(req.params.operatorId);
    sendSuccess(res, { dashboard });
}
export async function listTenantStaffHandler(req, res) {
    const staff = await listTenantStaff(req.params.operatorId);
    sendSuccess(res, { staff });
}
export async function createTenantStaffHandler(req, res) {
    const staff = await createTenantStaff(req.params.operatorId, req.body);
    sendSuccess(res, { staff }, { statusCode: 201 });
}
export async function updateTenantStaffHandler(req, res) {
    const staff = await updateTenantStaff(req.params.operatorId, req.params.userId, req.body);
    sendSuccess(res, { staff });
}
//# sourceMappingURL=controller.js.map