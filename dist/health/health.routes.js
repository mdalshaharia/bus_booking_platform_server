import { Router } from "express";
import { sendSuccess } from "../lib/response.js";
import { checkHealth } from "./health.service.js";
export const healthRouter = Router();
healthRouter.get("/", async (_req, res) => {
    const report = await checkHealth();
    sendSuccess(res, report, { statusCode: report.status === "ok" ? 200 : 503 });
});
//# sourceMappingURL=health.routes.js.map